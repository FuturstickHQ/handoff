import type { Server, Socket } from "socket.io";
import {
  LIMITS,
  sessionCreateSchema,
  sessionDecisionSchema,
  sessionJoinSchema,
  sessionLeaveSchema,
  sessionResumeSchema,
  signalRelaySchema,
  type Ack,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from "@fosi-drop/protocol";
import type { AppConfig } from "../config.js";
import type { Logger } from "../logger.js";
import { FixedWindowRateLimiter } from "../security/rateLimiter.js";
import {
  SessionManager,
  SessionOperationError,
} from "../sessions/SessionManager.js";
import type { SessionRecord } from "../sessions/types.js";

export interface SocketData {
  ip: string;
  sessionId?: string;
  peerId?: string;
}

export type SignalingIo = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;
export type SignalingSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

type AckFn = (response: Ack<unknown>) => void;

function respond(ack: unknown, response: Ack<unknown>): void {
  if (typeof ack !== "function") return;
  try {
    (ack as AckFn)(response);
  } catch {
    // A broken client acknowledgement must never crash the server.
  }
}

function fail(code: Extract<Ack<unknown>, { ok: false }>["error"]["code"], message: string): Ack<never> {
  return { ok: false, error: { code, message } };
}

/** Resolves the client IP, honouring a bounded number of trusted proxy hops. */
export function resolveClientIp(socket: SignalingSocket, trustProxyHops: number): string {
  if (trustProxyHops > 0) {
    const header = socket.handshake.headers["x-forwarded-for"];
    const raw = Array.isArray(header) ? header.join(",") : header;
    if (raw) {
      const parts = raw
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      const index = Math.max(0, parts.length - trustProxyHops);
      const candidate = parts[index];
      if (candidate && candidate.length <= 64) return candidate;
    }
  }
  return socket.handshake.address || "unknown";
}

export interface SocketLayerHandle {
  stop(): void;
}

export function registerSocketHandlers(
  io: SignalingIo,
  manager: SessionManager,
  config: AppConfig,
  logger: Logger,
): SocketLayerHandle {
  const eventsLimiter = new FixedWindowRateLimiter();
  const joinLimiter = new FixedWindowRateLimiter();
  const createLimiter = new FixedWindowRateLimiter();
  const connectionCounts = new Map<string, number>();
  let stopped = false;

  const consumeEvent = (socket: SignalingSocket): boolean =>
    eventsLimiter.consume(socket.id, config.rateLimit.maxEvents, config.rateLimit.windowMs).allowed;

  const consumeJoin = (socket: SignalingSocket): boolean => {
    const { windowMs, maxJoins } = config.rateLimit;
    const bySocket = joinLimiter.consume(`s:${socket.id}`, maxJoins, windowMs).allowed;
    const byIp = joinLimiter.consume(`ip:${socket.data.ip}`, maxJoins, windowMs).allowed;
    return bySocket && byIp;
  };

  const consumeCreate = (socket: SignalingSocket): boolean => {
    const { windowMs, maxCreates } = config.rateLimit;
    const bySocket = createLimiter.consume(`s:${socket.id}`, maxCreates, windowMs).allowed;
    const byIp = createLimiter.consume(`ip:${socket.data.ip}`, maxCreates, windowMs).allowed;
    return bySocket && byIp;
  };

  // Limit concurrent connections per IP before the Socket.IO connection is established.
  io.use((socket, next) => {
    if (stopped) return next(new Error("Server is shutting down"));
    const ip = resolveClientIp(socket, config.trustProxyHops);
    const current = connectionCounts.get(ip) ?? 0;
    if (current >= config.maxConnectionsPerIp) {
      return next(new Error("Connection limit reached"));
    }
    connectionCounts.set(ip, current + 1);
    socket.data.ip = ip;
    next();
  });

  const snapshotFor = (session: SessionRecord, peerId: string) => manager.snapshotFor(session, peerId);

  // Relay server-side session lifecycle events to connected peers.
  const unsubscribeManager = manager.onEvent((event) => {
    switch (event.type) {
      case "peer-offline":
        io.to(event.sessionId).emit("session:peer-offline", { peerId: event.peerId });
        break;
      case "peer-reconnected":
        for (const peer of event.session.peers) {
          if (peer.id === event.peerId || !peer.socketId) continue;
          io.to(peer.socketId).emit("session:peer-reconnected", {
            session: snapshotFor(event.session, peer.id),
            peerId: event.peerId,
          });
        }
        break;
      case "peer-left":
        if (event.ended) {
          io.to(event.session.id).emit("session:expired", {
            sessionId: event.session.id,
            reason: "ended",
          });
        } else {
          for (const peer of event.session.peers) {
            if (!peer.socketId) continue;
            io.to(peer.socketId).emit("session:peer-left", {
              session: snapshotFor(event.session, peer.id),
              peerId: event.peerId,
            });
          }
        }
        break;
      case "session-expired":
        io.to(event.sessionId).emit("session:expired", {
          sessionId: event.sessionId,
          reason: event.reason,
        });
        break;
    }
  });

  const run = <T>(
    socket: SignalingSocket,
    ack: unknown,
    eventName: string,
    work: () => Promise<Ack<T>>,
  ): void => {
    void work()
      .then((result) => respond(ack, result))
      .catch((error: unknown) => {
        if (error instanceof SessionOperationError) {
          respond(ack, fail(error.code, error.message));
          return;
        }
        logger.error("socket handler failed", {
          event: eventName,
          error: error instanceof Error ? error.message : "unknown",
        });
        respond(ack, fail("INTERNAL_ERROR", "Something went wrong. Please try again."));
      });
  };

  const requireContext = (socket: SignalingSocket): { sessionId: string; peerId: string } => {
    const { sessionId, peerId } = socket.data;
    if (!sessionId || !peerId) {
      throw new SessionOperationError("NOT_AUTHORIZED", "Join or create a session first.");
    }
    return { sessionId, peerId };
  };

  io.on("connection", (socket) => {
    logger.debug("socket connected", { sockets: io.engine.clientsCount });

    socket.on("session:create", (payload, ack) => {
      run(socket, ack, "session:create", async () => {
        if (!consumeEvent(socket)) return fail("RATE_LIMITED", "Too many requests. Please slow down.");
        if (!consumeCreate(socket)) return fail("RATE_LIMITED", "Too many session attempts. Please wait a moment.");
        const parsed = sessionCreateSchema.safeParse(payload);
        if (!parsed.success) return fail("INVALID_PAYLOAD", "Invalid session request.");
        const created = await manager.createSession(parsed.data, socket.id);
        socket.data.sessionId = created.session.id;
        socket.data.peerId = created.peer.id;
        await socket.join(created.session.id);
        return {
          ok: true,
          data: {
            session: snapshotFor(created.session, created.peer.id),
            peerId: created.peer.id,
            peerToken: created.peerToken,
            pairing: created.pairing,
          },
        };
      });
    });

    socket.on("session:join", (payload, ack) => {
      run(socket, ack, "session:join", async () => {
        if (!consumeEvent(socket)) return fail("RATE_LIMITED", "Too many requests. Please slow down.");
        if (!consumeJoin(socket)) {
          return fail("RATE_LIMITED", "Too many pairing attempts. Please wait a moment and try again.");
        }
        const parsed = sessionJoinSchema.safeParse(payload);
        if (!parsed.success) return fail("INVALID_PAYLOAD", "Invalid pairing request.");
        const joined = await manager.joinSession(parsed.data, socket.id);
        socket.data.sessionId = joined.session.id;
        socket.data.peerId = joined.peer.id;
        await socket.join(joined.session.id);

        const host = joined.session.peers.find((peer) => peer.isHost);
        if (host?.socketId) {
          io.to(host.socketId).emit("session:peer-joined", {
            session: snapshotFor(joined.session, host.id),
          });
        }
        return {
          ok: true,
          data: {
            session: snapshotFor(joined.session, joined.peer.id),
            peerId: joined.peer.id,
            peerToken: joined.peerToken,
          },
        };
      });
    });

    socket.on("session:resume", (payload, ack) => {
      run(socket, ack, "session:resume", async () => {
        if (!consumeEvent(socket)) return fail("RATE_LIMITED", "Too many requests. Please slow down.");
        const parsed = sessionResumeSchema.safeParse(payload);
        if (!parsed.success) return fail("INVALID_PAYLOAD", "Invalid resume request.");
        const resumed = await manager.resumeSession(parsed.data, socket.id);

        // If another live socket still holds this peer, retire it to avoid split brain.
        if (resumed.previousSocketId && resumed.previousSocketId !== socket.id) {
          const previous = io.sockets.sockets.get(resumed.previousSocketId);
          if (previous) {
            previous.emit("session:expired", { sessionId: resumed.session.id, reason: "ended" });
            previous.data.sessionId = undefined;
            previous.data.peerId = undefined;
            previous.leave(resumed.session.id);
            previous.disconnect(true);
          }
        }

        socket.data.sessionId = resumed.session.id;
        socket.data.peerId = resumed.peer.id;
        await socket.join(resumed.session.id);
        return {
          ok: true,
          data: {
            session: snapshotFor(resumed.session, resumed.peer.id),
            peerId: resumed.peer.id,
            peerToken: resumed.peerToken,
          },
        };
      });
    });

    socket.on("session:decision", (payload, ack) => {
      run(socket, ack, "session:decision", async () => {
        if (!consumeEvent(socket)) return fail("RATE_LIMITED", "Too many requests. Please slow down.");
        const parsed = sessionDecisionSchema.safeParse(payload);
        if (!parsed.success) return fail("INVALID_PAYLOAD", "Invalid confirmation request.");
        const context = requireContext(socket);
        if (parsed.data.sessionId !== context.sessionId) {
          return fail("NOT_AUTHORIZED", "Session mismatch.");
        }
        const result = await manager.decide(context.sessionId, context.peerId, parsed.data);

        if (result.approved) {
          for (const peer of result.session.peers) {
            if (!peer.socketId) continue;
            io.to(peer.socketId).emit("session:paired", {
              session: snapshotFor(result.session, peer.id),
            });
          }
          return { ok: true, data: snapshotFor(result.session, context.peerId) };
        }

        if (result.targetSocketId) {
          const target = io.sockets.sockets.get(result.targetSocketId);
          if (target) {
            target.emit("session:rejected", {
              session: snapshotFor(result.session, context.peerId),
              peerId: result.targetPeerId,
            });
            target.data.sessionId = undefined;
            target.data.peerId = undefined;
            target.leave(result.session.id);
          }
        }
        return { ok: true, data: snapshotFor(result.session, context.peerId) };
      });
    });

    socket.on("session:leave", (payload, ack) => {
      run(socket, ack, "session:leave", async () => {
        if (!consumeEvent(socket)) return fail("RATE_LIMITED", "Too many requests. Please slow down.");
        const parsed = sessionLeaveSchema.safeParse(payload);
        if (!parsed.success) return fail("INVALID_PAYLOAD", "Invalid leave request.");
        const context = requireContext(socket);
        if (parsed.data.sessionId !== context.sessionId) {
          return fail("NOT_AUTHORIZED", "Session mismatch.");
        }
        await manager.leave(context.sessionId, context.peerId);
        socket.data.sessionId = undefined;
        socket.data.peerId = undefined;
        socket.leave(context.sessionId);
        return { ok: true, data: { left: true } };
      });
    });

    socket.on("signal:relay", (payload, ack) => {
      run(socket, ack, "signal:relay", async () => {
        if (!consumeEvent(socket)) return fail("RATE_LIMITED", "Too many requests. Please slow down.");
        const parsed = signalRelaySchema.safeParse(payload);
        if (!parsed.success) return fail("INVALID_PAYLOAD", "Invalid signaling message.");
        const context = requireContext(socket);
        if (parsed.data.sessionId !== context.sessionId) {
          return fail("NOT_AUTHORIZED", "Session mismatch.");
        }
        let serializedLength: number;
        try {
          serializedLength = JSON.stringify(parsed.data.signal).length;
        } catch {
          return fail("INVALID_PAYLOAD", "Invalid signaling message.");
        }
        if (serializedLength > LIMITS.MAX_SIGNAL_JSON_BYTES) {
          return fail("SIGNAL_TOO_LARGE", "Signaling message is too large.");
        }

        const session = await manager.requirePairedPeer(context.sessionId, context.peerId);
        const other = session.peers.find((peer) => peer.id !== context.peerId);
        if (!other) return fail("PEER_NOT_FOUND", "The other device is not available.");
        if (!other.connected || !other.socketId) {
          return fail("PEER_OFFLINE", "The other device is offline.");
        }
        io.to(other.socketId).emit("signal:relayed", {
          fromPeerId: context.peerId,
          signal: parsed.data.signal,
        });
        return { ok: true, data: { relayed: true } };
      });
    });

    socket.on("disconnect", () => {
      const count = connectionCounts.get(socket.data.ip) ?? 0;
      if (count <= 1) connectionCounts.delete(socket.data.ip);
      else connectionCounts.set(socket.data.ip, count - 1);

      const { sessionId, peerId } = socket.data;
      socket.data.sessionId = undefined;
      socket.data.peerId = undefined;
      if (sessionId && peerId) {
        void manager.disconnect(sessionId, peerId, socket.id).catch((error) => {
          logger.error("disconnect handling failed", {
            error: error instanceof Error ? error.message : "unknown",
          });
        });
      }
    });
  });

  return {
    stop() {
      stopped = true;
      unsubscribeManager();
      eventsLimiter.clear();
      joinLimiter.clear();
      createLimiter.clear();
      connectionCounts.clear();
    },
  };
}
