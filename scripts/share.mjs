#!/usr/bin/env node
/**
 * Handoff - share from this device (no hosting required).
 *
 * Builds the app, starts a single local server (signaling + built web app),
 * exposes it through a public HTTPS tunnel (Cloudflare Quick Tunnel or ngrok),
 * and prints the public link to open on both devices. The signaling server
 * only coordinates the connection; file bytes still travel peer-to-peer.
 *
 *   pnpm share
 *   pnpm share --tunnel cloudflared
 *   pnpm share --tunnel ngrok
 *   pnpm share --skip-build
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IS_WIN = process.platform === "win32";
const DEFAULT_PORT = 8787;
const TUNNEL_TIMEOUT_MS = 45_000;
const ANSI_ESCAPE = String.fromCharCode(27);
const ANSI_PATTERN = new RegExp(`${ANSI_ESCAPE}\\[[0-9;?]*[a-zA-Z]`, "g");

const HELP = `
Handoff - share from this device (no hosting required)

Usage:
  pnpm share [options]

Options:
  -t, --tunnel <name>   Tunnel provider: auto (default), cloudflared, or ngrok.
                        "auto" prefers cloudflared, then ngrok.
  -p, --port <port>     Local port to try first (default ${DEFAULT_PORT}; the next
                        free port is used if it is busy).
      --skip-build      Reuse the existing build instead of running \`pnpm build\`.
  -h, --help            Show this help.

Providers:
  cloudflared   Cloudflare Quick Tunnel - free, no account needed.
                Install: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
                Windows: winget install --id Cloudflare.cloudflared
                macOS:   brew install cloudflared
  ngrok         Needs a free authtoken: https://dashboard.ngrok.com/get-started/your-authtoken
                Then run: ngrok config add-authtoken <token>

Both devices open the printed public link. Keep the window open while sharing;
press Ctrl+C to stop. Files are sent directly between the devices over an
encrypted WebRTC connection - nothing is uploaded to the tunnel provider.
`;

const stripAnsi = (value) => value.replace(ANSI_PATTERN, "");

function tail(output, lines = 6) {
  const clean = stripAnsi(output)
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  if (clean.length === 0) return "";
  return `\n  ${clean.slice(-lines).join("\n  ")}`;
}

/** Resolve an executable on PATH so we can spawn it directly (clean kill on Windows). */
function findBinary(name) {
  const finder = IS_WIN ? "where" : "which";
  const result = spawnSync(finder, [name], { encoding: "utf8" });
  if (result.status !== 0) return null;
  const match = (result.stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return match || null;
}

const TUNNELS = {
  cloudflared: {
    label: "Cloudflare Quick Tunnel",
    installHint:
      "Install cloudflared, then run `pnpm share` again:\n" +
      "    https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/\n" +
      "    Windows: winget install --id Cloudflare.cloudflared   macOS: brew install cloudflared",
    args: (port) => ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"],
    extract: (text) => text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i)?.[0] ?? null,
    note: null,
  },
  ngrok: {
    label: "ngrok",
    installHint:
      "Install ngrok and add your free authtoken, then run `pnpm share` again:\n" +
      "    https://dashboard.ngrok.com/get-started/your-authtoken\n" +
      "    ngrok config add-authtoken <token>",
    args: (port) => ["http", `http://127.0.0.1:${port}`, "--log", "stdout", "--log-format", "logfmt"],
    extract: (text) =>
      text.match(/msg="started tunnel"[^\n]*\burl="?(https:\/\/[^\s"]+)/)?.[1] ?? null,
    friendlyError: (output) =>
      /ERR_NGROK_4018|ERR_NGROK_105|authtoken|authentication failed/i.test(output)
        ? "\n  ngrok needs a free authtoken: https://dashboard.ngrok.com/get-started/your-authtoken\n  Then run: ngrok config add-authtoken <token>"
        : null,
    note: "ngrok's free tier may show a one-time \"Visit Site\" notice - click it to continue.",
  },
};

function parsePort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid port "${value}". Use a number between 1 and 65535.`);
  }
  return port;
}

function normalizeTunnel(value) {
  const name = value.trim().toLowerCase();
  if (name === "auto") return "auto";
  if (name === "cloudflare" || name === "cloudflared") return "cloudflared";
  if (name === "ngrok") return "ngrok";
  throw new Error(`Unknown tunnel "${value}". Use auto, cloudflared, or ngrok.`);
}

function parseArgs(argv) {
  const options = { tunnel: "auto", port: DEFAULT_PORT, skipBuild: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      options.help = true;
    } else if (arg === "--skip-build") {
      options.skipBuild = true;
    } else if (arg === "--tunnel" || arg === "-t") {
      const value = argv[i + 1];
      if (!value) throw new Error("--tunnel needs a value: auto, cloudflared, or ngrok.");
      options.tunnel = normalizeTunnel(value);
      i += 1;
    } else if (arg.startsWith("--tunnel=")) {
      options.tunnel = normalizeTunnel(arg.slice("--tunnel=".length));
    } else if (arg === "--port" || arg === "-p") {
      const value = argv[i + 1];
      if (!value) throw new Error("--port needs a number.");
      options.port = parsePort(value);
      i += 1;
    } else if (arg.startsWith("--port=")) {
      options.port = parsePort(arg.slice("--port=".length));
    } else {
      throw new Error(`Unknown option: ${arg}. Run with --help for usage.`);
    }
  }
  return options;
}

function build() {
  console.log("Building Handoff (packages, signaling, web)...\n");
  // On Windows pnpm is a .cmd shim, so it has to run through the shell; pass a
  // single command string there to avoid Node's shell-args deprecation warning.
  const result = IS_WIN
    ? spawnSync("pnpm build", { cwd: ROOT, stdio: "inherit", shell: true })
    : spawnSync("pnpm", ["build"], { cwd: ROOT, stdio: "inherit" });
  if (result.status !== 0) throw new Error("The build failed. Fix the errors above and try again.");
}

function canBind(port, host) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => {
      probe.close(() => resolve(true));
    });
    probe.listen(port, host);
  });
}

async function isPortFree(port) {
  // Check both the loopback bind we use and the wildcard bind. On Windows a
  // 127.0.0.1 bind can succeed while another process listens on 0.0.0.0:port.
  return (await canBind(port, "127.0.0.1")) && (await canBind(port, "0.0.0.0"));
}

async function findFreePort(start) {
  for (let port = start; port < start + 25 && port <= 65_535; port += 1) {
    if (await isPortFree(port)) return port;
  }
  throw new Error(`No free port found between ${start} and ${Math.min(start + 24, 65_535)}.`);
}

function startTunnel(provider, bin, port) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, provider.args(port), {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let settled = false;

    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };

    const consume = (chunk) => {
      output = (output + chunk.toString("utf8")).slice(-8000);
      if (settled) return;
      const publicUrl = provider.extract(stripAnsi(output));
      if (publicUrl) {
        // Listeners stay attached so the tunnel's pipes keep draining, but the
        // promise resolves once.
        settle(resolve, { child, publicUrl });
      }
    };
    child.stdout.on("data", consume);
    child.stderr.on("data", consume);

    const timer = setTimeout(() => {
      settle(reject, new Error(`timed out after ${TUNNEL_TIMEOUT_MS / 1000}s waiting for a public URL.${tail(output)}`));
      try {
        child.kill();
      } catch {
        // Ignore: the process may already be gone.
      }
    }, TUNNEL_TIMEOUT_MS);

    child.once("error", (error) => {
      settle(reject, new Error(`could not start (${error.message}).`));
    });
    child.once("exit", (code, signal) => {
      const friendly = provider.friendlyError?.(stripAnsi(output));
      const detail = friendly ?? tail(output);
      settle(
        reject,
        new Error(`exited before a public URL was issued (${signal ?? `code ${code}`}).${detail}`),
      );
    });
  });
}

async function openTunnel(port, requested) {
  const names = requested === "auto" ? ["cloudflared", "ngrok"] : [requested];
  const failures = [];
  for (const name of names) {
    const provider = TUNNELS[name];
    const bin = findBinary(name);
    if (!bin) {
      const message = `${provider.label}: not installed.\n  ${provider.installHint}`;
      if (requested !== "auto") throw new Error(message);
      failures.push(message);
      continue;
    }
    try {
      const { child, publicUrl } = await startTunnel(provider, bin, port);
      return { name, provider, child, publicUrl };
    } catch (error) {
      const message = `${provider.label}: ${error.message}`;
      if (requested !== "auto") throw new Error(message, { cause: error });
      failures.push(message);
    }
  }
  throw new Error(
    `No tunnel provider could be started.\n\n${failures.join("\n\n")}\n\n` +
      "You can also pass --tunnel cloudflared or --tunnel ngrok explicitly. See --help.",
  );
}

function startServer({ port, publicUrl }) {
  const entry = path.join(ROOT, "apps", "signaling", "dist", "index.js");
  const webDist = path.join(ROOT, "apps", "web", "dist");
  if (!existsSync(entry) || !existsSync(path.join(webDist, "index.html"))) {
    throw new Error("Build output is missing. Run `pnpm share` without --skip-build first.");
  }
  const origins = [`http://localhost:${port}`, `http://127.0.0.1:${port}`, publicUrl].join(",");
  const child = spawn(process.execPath, [entry], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(port),
      WEB_ORIGIN: origins,
      WEB_DIST_DIR: webDist,
      TRUST_PROXY_HOPS: process.env.TRUST_PROXY_HOPS ?? "1",
      LOG_LEVEL: process.env.LOG_LEVEL ?? "warn",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  const collect = (chunk) => {
    output = (output + chunk.toString("utf8")).slice(-8000);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  return { child, getOutput: () => output };
}

async function waitForServer({ child, getOutput }, port) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`The local server exited before becoming ready (${child.signalCode ?? `code ${child.exitCode}`}).${tail(getOutput())}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/readyz`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`The local server did not become ready on port ${port} in time.${tail(getOutput())}`);
}

function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill();
  } catch {
    // Best effort.
  }
}

function printBanner({ provider, publicUrl, port }) {
  console.log("");
  console.log("  Handoff is live - shared from this device.");
  console.log("");
  console.log(`  Public link    ${publicUrl}`);
  console.log(`  This device    http://localhost:${port}`);
  console.log("");
  console.log("  Open the PUBLIC link on BOTH devices (the QR code and join link use it).");
  console.log("  Files travel directly between the devices, end-to-end encrypted.");
  if (provider.note) console.log(`  Note: ${provider.note}`);
  console.log("");
  console.log(`  Tunnel: ${provider.label} | Keep this window open | Press Ctrl+C to stop sharing.`);
  console.log("");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }

  if (!options.skipBuild) build();

  const port = await findFreePort(options.port);
  if (port !== options.port) {
    console.log(`Port ${options.port} is busy; using port ${port} instead.`);
  }

  console.log(`Opening a public tunnel to 127.0.0.1:${port}...`);
  const { provider, child: tunnelChild, publicUrl } = await openTunnel(port, options.tunnel);

  let server;
  try {
    server = startServer({ port, publicUrl });
    await waitForServer(server, port);
  } catch (error) {
    stopChild(server?.child);
    stopChild(tunnelChild);
    throw error;
  }

  printBanner({ provider, publicUrl, port });

  let stopping = false;
  const shutdown = (code) => {
    if (stopping) return;
    stopping = true;
    stopChild(server.child);
    stopChild(tunnelChild);
    process.exit(code);
  };

  server.child.once("exit", (code, signal) => {
    if (stopping) return;
    console.error(`\nThe local server stopped unexpectedly (${signal ?? `code ${code}`}).${tail(server.getOutput())}`);
    shutdown(1);
  });
  tunnelChild.once("exit", (code, signal) => {
    if (stopping) return;
    console.error(`\nThe ${provider.label} tunnel closed (${signal ?? `code ${code}`}). Stopping Handoff.`);
    shutdown(1);
  });
  process.once("SIGINT", () => shutdown(0));
  process.once("SIGTERM", () => shutdown(0));
  process.once("SIGHUP", () => shutdown(0));
}

main().catch((error) => {
  console.error(`\nCould not start sharing:\n${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
