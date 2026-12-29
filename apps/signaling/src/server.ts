import { existsSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import path from "node:path";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { Server } from "socket.io";
import { LIMITS, PROTOCOL_VERSION } from "@fosi-drop/protocol";
import type { AppConfig } from "./config.js";
import {
  registerSocketHandlers,
  type SignalingIo,
  type SocketData,
  type SocketLayerHandle,
} from "./events/registerHandlers.js";
import { createLogger, type Logger } from "./logger.js";
import { buildIceServers } from "./security/crypto.js";
import { SessionManager } from "./sessions/SessionManager.js";
import { InMemorySessionStore } from "./sessions/types.js";
import type { ClientToServerEvents, ServerToClientEvents } from "@fosi-drop/protocol";

export interface SignalingServerOptions {
  logger?: Logger;
  manager?: SessionManager;
}

export interface StartedServer {
  port: number;
  url: string;
}

export interface SignalingServer {
  app: express.Express;
  httpServer: HttpServer;
  io: SignalingIo;
  manager: SessionManager;
  config: AppConfig;
  start(portOverride?: number): Promise<StartedServer>;
  stop(): Promise<void>;
}

export function createSignalingServer(
  config: AppConfig,
  options: SignalingServerOptions = {},
): SignalingServer {
  const logger = options.logger ?? createLogger(config.logLevel);
  const manager =
    options.manager ??
    new SessionManager({
      store: new InMemorySessionStore(),
      sessionTtlMs: config.sessionTtlMs,
      disconnectGraceMs: config.disconnectGraceMs,
      pairedSessionTtlMs: config.pairedSessionTtlMs,
      maxSessionPeers: config.maxSessionPeers,
      maxSessions: config.maxSessions,
      logger,
    });

  const allowedOrigins = new Set(config.webOrigins);
  const webDistDir = config.webDistDir;
  const webIndex = webDistDir ? path.join(webDistDir, "index.html") : null;
  if (webDistDir && !existsSync(webIndex as string)) {
    throw new Error(`WEB_DIST_DIR does not contain a built web app (index.html is missing): ${webDistDir}`);
  }
  const startedAt = Date.now();
  let shuttingDown = false;

  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxyHops > 0) app.set("trust proxy", config.trustProxyHops);

  // Optional single-process hosting: serve the built web app on the same
  // origin as the API and Socket.IO (used by `pnpm share` and simple
  // self-hosting without a reverse proxy). The app gets its own CSP; the API
  // below keeps the strict `default-src 'none'` policy.
  if (webDistDir && webIndex) {
    app.use(
      helmet({
        contentSecurityPolicy: {
          useDefaults: false,
          directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", "data:", "blob:"],
            fontSrc: ["'self'"],
            connectSrc: ["'self'", "ws:", "wss:"],
            mediaSrc: ["'self'", "blob:"],
            frameAncestors: ["'none'"],
            baseUri: ["'none'"],
            formAction: ["'self'"],
            objectSrc: ["'none'"],
          },
        },
        crossOriginResourcePolicy: { policy: "same-site" },
        hsts: config.nodeEnv === "production" ? undefined : false,
      }),
    );
    const assetsPrefix = `${path.join(webDistDir, "assets")}${path.sep}`;
    app.use(
      express.static(webDistDir, {
        index: false,
        redirect: false,
        setHeaders: (res, filePath) => {
          // Vite emits content-hashed bundles under /assets; everything else
          // (index.html, favicon, theme.js) is revalidated on each visit.
          res.setHeader(
            "Cache-Control",
            filePath.startsWith(assetsPrefix) ? "public, max-age=31536000, immutable" : "no-cache",
          );
        },
      }),
    );
    // SPA fallback for extension-less paths that are not server endpoints.
    // The client uses hash routing, so this mainly covers "/" and deep links.
    app.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      const pathname = req.path;
      if (
        pathname.startsWith("/api") ||
        pathname === "/healthz" ||
        pathname === "/readyz" ||
        pathname.startsWith("/socket.io")
      ) {
        return next();
      }
      if (path.extname(pathname)) return next();
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(webIndex, (error) => {
        if (error) next(error);
      });
    });
  }

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: "same-site" },
      hsts: config.nodeEnv === "production" ? undefined : false,
    }),
  );
  app.use(express.json({ limit: "16kb" }));

  // Strict Origin validation for browser API calls. Requests without an Origin
  // header are same-origin navigations / server-side health probes.
  const requireAllowedOrigin = (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
      res.status(403).json({ error: "origin_not_allowed" });
      return;
    }
    next();
  };

  app.use(
    "/api",
    requireAllowedOrigin,
    cors({
      origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
      methods: ["GET", "OPTIONS"],
      credentials: false,
      maxAge: 600,
    }),
    rateLimit({
      windowMs: 60_000,
      limit: 180,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      message: { error: "rate_limited" },
    }),
  );

  app.get("/healthz", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      status: "ok",
      service: "fosi-drop-signaling",
      version: PROTOCOL_VERSION,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    });
  });

  app.get("/readyz", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (shuttingDown) {
      res.status(503).json({ status: "shutting_down" });
      return;
    }
    try {
      // Touch the session store so readiness reflects real store availability.
      void manager.sessionCount;
      res.status(200).json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });

  app.get("/api/config", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ice = buildIceServers(config.stunServers, config.turn);
    res.status(200).json({
      protocolVersion: PROTOCOL_VERSION,
      iceServers: ice.iceServers,
      turnEnabled: ice.turnEnabled,
      turnTtlSeconds: ice.turnTtlSeconds,
      sessionTtlSeconds: Math.floor(config.sessionTtlMs / 1000),
      limits: {
        maxFilesPerTransfer: LIMITS.MAX_FILES_PER_TRANSFER,
        maxFileSize: LIMITS.MAX_FILE_SIZE,
        maxTotalBytes: LIMITS.MAX_TOTAL_BYTES,
        maxSessionPeers: config.maxSessionPeers,
      },
    });
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  // Never leak stack traces or internals to clients.
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    logger.error("http request failed", {
      error: error instanceof Error ? error.message : "unknown",
    });
    if (res.headersSent) return;
    res.status(500).json({ error: "internal_error" });
  });

  const httpServer = createServer(app);
  const io: SignalingIo = new Server<
    ClientToServerEvents,
    ServerToClientEvents,
    Record<string, never>,
    SocketData
  >(httpServer, {
    cors: {
      origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
      methods: ["GET", "POST"],
      credentials: false,
    },
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      if (!origin || allowedOrigins.has(origin)) callback(null, true);
      else callback("Origin not allowed", false);
    },
    maxHttpBufferSize: 64 * 1024,
    pingInterval: 25_000,
    pingTimeout: 20_000,
    transports: ["websocket", "polling"],
  });

  const socketLayer: SocketLayerHandle = registerSocketHandlers(io, manager, config, logger);

  let started: StartedServer | null = null;

  return {
    app,
    httpServer,
    io,
    manager,
    config,
    async start(portOverride?: number): Promise<StartedServer> {
      if (started) return started;
      const port = portOverride ?? config.port;
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        httpServer.once("error", onError);
        httpServer.listen(port, config.host, () => {
          httpServer.off("error", onError);
          resolve();
        });
      });
      const address = httpServer.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      manager.startSweep(2000);
      started = { port: actualPort, url: `http://${config.host}:${actualPort}` };
      logger.info("signaling server listening", {
        port: actualPort,
        origins: config.webOrigins.length,
        turnEnabled: Boolean(config.turn),
        turnEphemeral: Boolean(config.turn?.secret),
      });
      if (config.turn && !config.turn.secret) {
        logger.warn("TURN is configured with static credentials; prefer TURN_SECRET for short-lived credentials");
      }
      return started;
    },
    async stop(): Promise<void> {
      if (shuttingDown) return;
      shuttingDown = true;
      socketLayer.stop();
      manager.stop();
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });
      if (httpServer.listening) {
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
      started = null;
    },
  };
}
