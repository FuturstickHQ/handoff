import { loadConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { createSignalingServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const logger = createLogger(config.logLevel);
  const server = createSignalingServer(config, { logger });
  await server.start();

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info("shutting down", { signal });
    const forceExit = setTimeout(() => {
      logger.error("graceful shutdown timed out");
      process.exit(1);
    }, 10_000);
    forceExit.unref();
    void server
      .stop()
      .then(() => {
        clearTimeout(forceExit);
        process.exit(0);
      })
      .catch((error: unknown) => {
        logger.error("shutdown failed", { error: error instanceof Error ? error.message : "unknown" });
        process.exit(1);
      });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  // Configuration errors are safe to print; they never contain secret values.
  console.error(error instanceof Error ? error.message : "Failed to start signaling server");
  process.exit(1);
});
