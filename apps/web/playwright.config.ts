import { defineConfig, devices } from "@playwright/test";

const WEB_ORIGIN = "http://127.0.0.1:5173";
const SIGNALING_PORT = 8787;

/**
 * End-to-end tests run against a real signaling server and a real Vite dev
 * server. Two browser contexts pair over WebRTC on the loopback interface;
 * STUN is disabled so the connection is deterministically direct.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  use: {
    baseURL: WEB_ORIGIN,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    acceptDownloads: true,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "node dist/index.js",
      cwd: "../signaling",
      url: `http://127.0.0.1:${SIGNALING_PORT}/healthz`,
      env: {
        NODE_ENV: "test",
        PORT: String(SIGNALING_PORT),
        HOST: "127.0.0.1",
        WEB_ORIGIN,
        STUN_SERVERS: "",
        LOG_LEVEL: "warn",
        TRUST_PROXY_HOPS: "0",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec vite --host 127.0.0.1 --port 5173 --strictPort",
      cwd: ".",
      url: WEB_ORIGIN,
      env: {
        VITE_DEV_SIGNALING_TARGET: `http://127.0.0.1:${SIGNALING_PORT}`,
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
