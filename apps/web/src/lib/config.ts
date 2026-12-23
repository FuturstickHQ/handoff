import { LIMITS, PROTOCOL_VERSION } from "@fosi-drop/protocol";

export interface ClientConfig {
  protocolVersion: number;
  iceServers: RTCIceServer[];
  turnEnabled: boolean;
  turnTtlSeconds: number | null;
  sessionTtlSeconds: number;
  limits: {
    maxFilesPerTransfer: number;
    maxFileSize: number;
    maxTotalBytes: number;
    maxSessionPeers: number;
  };
  source: "server" | "fallback";
}

const FALLBACK_CONFIG: ClientConfig = {
  protocolVersion: PROTOCOL_VERSION,
  iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }],
  turnEnabled: false,
  turnTtlSeconds: null,
  sessionTtlSeconds: 300,
  limits: {
    maxFilesPerTransfer: LIMITS.MAX_FILES_PER_TRANSFER,
    maxFileSize: LIMITS.MAX_FILE_SIZE,
    maxTotalBytes: LIMITS.MAX_TOTAL_BYTES,
    maxSessionPeers: LIMITS.MAX_SESSION_PEERS,
  },
  source: "fallback",
};

/** Base URL of the signaling server. Empty string means same-origin. */
export function signalingBaseUrl(): string {
  const raw = (import.meta.env.VITE_SIGNALING_URL ?? "").trim();
  return raw.replace(/\/+$/, "");
}

export function apiUrl(path: string): string {
  return `${signalingBaseUrl()}${path}`;
}

function sanitizeIceServers(input: unknown): RTCIceServer[] {
  if (!Array.isArray(input)) return [];
  const servers: RTCIceServer[] = [];
  for (const entry of input) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as { urls?: unknown; username?: unknown; credential?: unknown };
    const urls = Array.isArray(candidate.urls)
      ? candidate.urls.filter((value): value is string => typeof value === "string")
      : typeof candidate.urls === "string"
        ? [candidate.urls]
        : [];
    if (urls.length === 0) continue;
    const server: RTCIceServer = { urls };
    if (typeof candidate.username === "string") server.username = candidate.username;
    if (typeof candidate.credential === "string") server.credential = candidate.credential;
    servers.push(server);
  }
  return servers;
}

/**
 * Fetches ICE configuration from the signaling server. Falls back to public
 * STUN defaults when the endpoint is unreachable so the UI can still explain
 * what is wrong instead of failing silently.
 */
export async function fetchClientConfig(signal?: AbortSignal): Promise<ClientConfig> {
  try {
    const response = await fetch(apiUrl("/api/config"), {
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      signal,
    });
    if (!response.ok) return { ...FALLBACK_CONFIG };
    const raw = (await response.json()) as Partial<ClientConfig>;
    // Honor an empty list from the server (operator disabled STUN/TURN and
    // wants no third-party ICE traffic). Only fall back when the response does
    // not contain a usable array at all.
    const iceServers = Array.isArray(raw.iceServers) ? sanitizeIceServers(raw.iceServers) : FALLBACK_CONFIG.iceServers;
    return {
      protocolVersion: typeof raw.protocolVersion === "number" ? raw.protocolVersion : PROTOCOL_VERSION,
      iceServers,
      turnEnabled: raw.turnEnabled === true,
      turnTtlSeconds: typeof raw.turnTtlSeconds === "number" ? raw.turnTtlSeconds : null,
      sessionTtlSeconds:
        typeof raw.sessionTtlSeconds === "number" ? raw.sessionTtlSeconds : FALLBACK_CONFIG.sessionTtlSeconds,
      limits: {
        maxFilesPerTransfer: raw.limits?.maxFilesPerTransfer ?? LIMITS.MAX_FILES_PER_TRANSFER,
        maxFileSize: raw.limits?.maxFileSize ?? LIMITS.MAX_FILE_SIZE,
        maxTotalBytes: raw.limits?.maxTotalBytes ?? LIMITS.MAX_TOTAL_BYTES,
        maxSessionPeers: raw.limits?.maxSessionPeers ?? LIMITS.MAX_SESSION_PEERS,
      },
      source: "server",
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return { ...FALLBACK_CONFIG };
  }
}

let cached: Promise<ClientConfig> | null = null;

export function getClientConfig(forceRefresh = false): Promise<ClientConfig> {
  if (!cached || forceRefresh) cached = fetchClientConfig();
  return cached;
}
