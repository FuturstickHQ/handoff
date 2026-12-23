import { io, type Socket } from "socket.io-client";
import type {
  Ack,
  ClientToServerEvents,
  ServerToClientEvents,
  SessionErrorCode,
} from "@fosi-drop/protocol";
import { signalingBaseUrl } from "./config";

export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

let socket: AppSocket | null = null;

export function getSocket(): AppSocket {
  if (!socket) {
    const base = signalingBaseUrl();
    socket = io(base || undefined, {
      path: "/socket.io",
      transports: ["websocket", "polling"],
      upgrade: true,
      withCredentials: false,
      autoConnect: false,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
      randomizationFactor: 0.4,
      timeout: 10_000,
    });
  }
  return socket;
}

export function disconnectSocket(): void {
  if (!socket) return;
  socket.removeAllListeners();
  socket.disconnect();
  socket = null;
}

export function socketErrorMessage(code: SessionErrorCode, fallback: string): string {
  switch (code) {
    case "RATE_LIMITED":
      return "Too many attempts. Please wait a moment and try again.";
    case "SESSION_NOT_FOUND":
    case "SESSION_EXPIRED":
      return "This session has expired or no longer exists.";
    case "INVALID_CREDENTIAL":
      return "That code or QR code is invalid or has expired. Check the code and try again.";
    case "SESSION_FULL":
      return "That session already has two devices paired.";
    case "PEER_OFFLINE":
      return "The other device is offline. Waiting for it to reconnect…";
    case "SERVER_BUSY":
      return "The signaling server is busy right now. Please try again in a moment.";
    case "CONNECTION_LIMIT":
      return "Too many connections from this network. Close extra tabs and try again.";
    default:
      return fallback;
  }
}

/** Emits a Socket.IO event with an acknowledgement and a local timeout. */
export function emitWithAck<T>(
  target: AppSocket,
  event: "session:create" | "session:join" | "session:resume" | "session:decision" | "session:leave" | "signal:relay",
  payload: unknown,
  timeoutMs = 9000,
): Promise<Ack<T>> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "The signaling server did not respond. Check your connection and try again.",
        },
      });
    }, timeoutMs);
    try {
      (target as unknown as { emit: (ev: string, p: unknown, cb: (res: Ack<T>) => void) => void }).emit(
        event,
        payload,
        (response: Ack<T>) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(response);
        },
      );
    } catch {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        error: { code: "INTERNAL_ERROR", message: "Could not reach the signaling server." },
      });
    }
  });
}

export function connectSocket(): Promise<AppSocket> {
  const target = getSocket();
  if (target.connected) return Promise.resolve(target);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out connecting to the signaling server."));
    }, 9000);
    const onConnect = () => {
      cleanup();
      resolve(target);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(new Error(error?.message || "Could not connect to the signaling server."));
    };
    const cleanup = () => {
      clearTimeout(timer);
      target.off("connect", onConnect);
      target.off("connect_error", onError);
    };
    target.on("connect", onConnect);
    target.on("connect_error", onError);
    target.connect();
  });
}
