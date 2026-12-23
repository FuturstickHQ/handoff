import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const SIGNALING_TARGET = process.env.VITE_DEV_SIGNALING_TARGET ?? "http://127.0.0.1:8787";

const proxy = {
  "/api": { target: SIGNALING_TARGET, changeOrigin: false },
  "/healthz": { target: SIGNALING_TARGET, changeOrigin: false },
  "/readyz": { target: SIGNALING_TARGET, changeOrigin: false },
  "/socket.io": { target: SIGNALING_TARGET, ws: true, changeOrigin: false },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy,
  },
  preview: {
    port: 4173,
    strictPort: true,
    proxy,
  },
  build: {
    target: "es2022",
    sourcemap: false,
  },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/setup.ts"],
    restoreMocks: true,
  },
});
