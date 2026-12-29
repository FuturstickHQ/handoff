import path from "node:path";
import { z } from "zod";

const csv = (value: string | undefined): string[] =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(8787),
  HOST: z.string().min(1).max(255).default("0.0.0.0"),
  WEB_ORIGIN: z.string().default("http://localhost:5173"),
  // Optional directory containing a built web app (apps/web/dist). When set,
  // the signaling server also serves the static app on the same port.
  WEB_DIST_DIR: z.string().default(""),
  SESSION_TTL: z.coerce.number().int().min(60).max(3600).default(300),
  MAX_SESSION_PEERS: z.coerce.number().int().min(2).max(2).default(2),
  DISCONNECT_GRACE: z.coerce.number().int().min(5).max(300).default(30),
  PAIRED_SESSION_TTL_HOURS: z.coerce.number().min(1).max(48).default(12),
  MAX_SESSIONS: z.coerce.number().int().min(10).max(100_000).default(5000),
  MAX_CONNECTIONS_PER_IP: z.coerce.number().int().min(1).max(1000).default(30),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(600_000).default(60_000),
  RATE_LIMIT_MAX_EVENTS: z.coerce.number().int().min(10).max(100_000).default(240),
  RATE_LIMIT_MAX_JOINS: z.coerce.number().int().min(1).max(1000).default(20),
  RATE_LIMIT_MAX_CREATES: z.coerce.number().int().min(1).max(1000).default(10),
  STUN_SERVERS: z.string().default("stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302"),
  TURN_URLS: z.string().default(""),
  TURN_USERNAME: z.string().default(""),
  TURN_CREDENTIAL: z.string().default(""),
  TURN_SECRET: z.string().default(""),
  TURN_TTL: z.coerce.number().int().min(60).max(86_400).default(3600),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error", "silent"]).default("info"),
});

export interface TurnConfig {
  urls: string[];
  username: string;
  credential: string;
  secret: string;
  ttlSeconds: number;
}

export interface AppConfig {
  nodeEnv: "development" | "production" | "test";
  port: number;
  host: string;
  webOrigins: string[];
  webDistDir: string | null;
  sessionTtlMs: number;
  maxSessionPeers: number;
  disconnectGraceMs: number;
  pairedSessionTtlMs: number;
  maxSessions: number;
  maxConnectionsPerIp: number;
  /** Number of trusted reverse-proxy hops for X-Forwarded-For (0 disables). */
  trustProxyHops: number;
  rateLimit: {
    windowMs: number;
    maxEvents: number;
    maxJoins: number;
    maxCreates: number;
  };
  stunServers: string[];
  turn: TurnConfig | null;
  logLevel: "debug" | "info" | "warn" | "error" | "silent";
}

function normalizeOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid origin in WEB_ORIGIN: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`WEB_ORIGIN must use http or https: ${raw}`);
  }
  return url.origin;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const data = parsed.data;
  const origins = [...new Set(csv(data.WEB_ORIGIN).map(normalizeOrigin))];
  if (origins.length === 0) throw new Error("WEB_ORIGIN must list at least one allowed origin");

  const turnUrls = csv(data.TURN_URLS);
  let turn: TurnConfig | null = null;
  if (turnUrls.length > 0) {
    if (data.TURN_SECRET) {
      turn = {
        urls: turnUrls,
        username: "",
        credential: "",
        secret: data.TURN_SECRET,
        ttlSeconds: data.TURN_TTL,
      };
    } else if (data.TURN_USERNAME && data.TURN_CREDENTIAL) {
      turn = {
        urls: turnUrls,
        username: data.TURN_USERNAME,
        credential: data.TURN_CREDENTIAL,
        secret: "",
        ttlSeconds: data.TURN_TTL,
      };
    } else {
      throw new Error(
        "TURN_URLS is set but no TURN credentials are configured. Set TURN_SECRET (recommended) or TURN_USERNAME and TURN_CREDENTIAL.",
      );
    }
  }

  return {
    nodeEnv: data.NODE_ENV,
    port: data.PORT,
    host: data.HOST,
    webOrigins: origins,
    webDistDir: data.WEB_DIST_DIR.trim() ? path.resolve(data.WEB_DIST_DIR.trim()) : null,
    sessionTtlMs: data.SESSION_TTL * 1000,
    maxSessionPeers: data.MAX_SESSION_PEERS,
    disconnectGraceMs: data.DISCONNECT_GRACE * 1000,
    pairedSessionTtlMs: data.PAIRED_SESSION_TTL_HOURS * 60 * 60 * 1000,
    maxSessions: data.MAX_SESSIONS,
    maxConnectionsPerIp: data.MAX_CONNECTIONS_PER_IP,
    trustProxyHops: data.TRUST_PROXY_HOPS,
    rateLimit: {
      windowMs: data.RATE_LIMIT_WINDOW_MS,
      maxEvents: data.RATE_LIMIT_MAX_EVENTS,
      maxJoins: data.RATE_LIMIT_MAX_JOINS,
      maxCreates: data.RATE_LIMIT_MAX_CREATES,
    },
    stunServers: csv(data.STUN_SERVERS),
    turn,
    logLevel: data.LOG_LEVEL,
  };
}

/** Test-friendly defaults. */
export function defaultTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: "test",
    port: 0,
    host: "127.0.0.1",
    webOrigins: ["http://localhost:5173"],
    webDistDir: null,
    sessionTtlMs: 300_000,
    maxSessionPeers: 2,
    disconnectGraceMs: 50,
    pairedSessionTtlMs: 12 * 60 * 60 * 1000,
    maxSessions: 5000,
    maxConnectionsPerIp: 50,
    trustProxyHops: 0,
    rateLimit: { windowMs: 60_000, maxEvents: 500, maxJoins: 100, maxCreates: 100 },
    stunServers: ["stun:stun.example.test:3478"],
    turn: null,
    logLevel: "silent",
    ...overrides,
  };
}
