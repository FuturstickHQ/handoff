import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { io as createClient, type Socket } from "socket.io-client";
import type {
  Ack,
  ClientToServerEvents,
  ServerToClientEvents,
  SessionCreated,
  SessionJoined,
  SessionSnapshot,
  SignalMessage,
} from "@fosi-drop/protocol";
import { defaultTestConfig, type AppConfig } from "../src/config.js";
import { createSignalingServer, type SignalingServer } from "../src/server.js";

type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const servers: SignalingServer[] = [];
const clients: TestSocket[] = [];
const ALLOWED_ORIGIN = "http://localhost:5173";

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  for (const server of servers.splice(0)) await server.stop();
});

async function startServer(overrides: Partial<AppConfig> = {}): Promise<SignalingServer> {
  const config = defaultTestConfig(overrides);
  const server = createSignalingServer(config);
  await server.start(0);
  servers.push(server);
  return server;
}

function connect(url: string, origin = ALLOWED_ORIGIN): Promise<TestSocket> {
  const socket: TestSocket = createClient(url, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
    timeout: 2500,
    extraHeaders: { Origin: origin },
  });
  clients.push(socket);
  return new Promise((resolve, reject) => {
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", (error) => reject(error));
  });
}

function emitAck<T>(socket: TestSocket, event: string, payload: unknown): Promise<Ack<T>> {
  return new Promise((resolve) => {
    (socket as unknown as { emit: (ev: string, p: unknown, cb: (res: Ack<T>) => void) => void }).emit(
      event,
      payload,
      (res: Ack<T>) => resolve(res),
    );
  });
}

function once<T>(socket: TestSocket, event: string, timeoutMs = 2500): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event as never, handler as never);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeoutMs);
    const handler = (data: T) => {
      clearTimeout(timer);
      resolve(data);
    };
    (socket as unknown as { once: (ev: string, cb: (data: T) => void) => void }).once(event, handler);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function createHost(
  socket: TestSocket,
  intent: "send" | "receive" = "send",
  displayName = "Host Laptop",
): Promise<Extract<Ack<SessionCreated>, { ok: true }>["data"]> {
  const res = await emitAck<SessionCreated>(socket, "session:create", {
    displayName,
    intent,
    device: { browser: "Chrome", os: "Windows", deviceType: "desktop" },
  });
  if (!res.ok) throw new Error(`create failed: ${res.error.code}`);
  return res.data;
}

async function joinGuest(
  socket: TestSocket,
  credential: { kind: "token"; value: string } | { kind: "code"; value: string },
  displayName = "Guest Phone",
): Promise<Extract<Ack<SessionJoined>, { ok: true }>["data"]> {
  const res = await emitAck<SessionJoined>(socket, "session:join", {
    credential,
    displayName,
    device: { browser: "Safari", os: "iOS / iPadOS", deviceType: "mobile" },
  });
  if (!res.ok) throw new Error(`join failed: ${res.error.code}`);
  return res.data;
}

async function pair(host: TestSocket, guest: TestSocket) {
  const created = await createHost(host);
  const joined = await joinGuest(guest, { kind: "token", value: created.pairing.token });
  const pairedGuest = once<{ session: SessionSnapshot }>(guest, "session:paired");
  const decision = await emitAck<SessionSnapshot>(host, "session:decision", {
    sessionId: created.session.id,
    peerId: joined.peerId,
    decision: "approve",
  });
  if (!decision.ok) throw new Error(`approve failed: ${decision.error.code}`);
  await pairedGuest;
  return { created, joined, hostSnapshot: decision.data };
}

describe("HTTP endpoints", () => {
  it("serves health, readiness and ICE configuration without leaking TURN secrets", async () => {
    const server = await startServer({
      stunServers: ["stun:stun.example.test:3478"],
      turn: {
        urls: ["turn:turn.example.test:3478?transport=udp"],
        username: "",
        credential: "",
        secret: "super-secret-turn-key",
        ttlSeconds: 600,
      },
    });
    const port = (server.httpServer.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    const health = (await (await fetch(`${base}/healthz`)).json()) as { status: string };
    const healthRes = await fetch(`${base}/healthz`);
    expect(healthRes.status).toBe(200);
    expect(health.status).toBe("ok");
    expect(healthRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(healthRes.headers.get("content-security-policy")).toContain("default-src 'none'");

    const readyRes = await fetch(`${base}/readyz`);
    expect(readyRes.status).toBe(200);
    expect(((await readyRes.json()) as { status: string }).status).toBe("ready");

    const configRes = await fetch(`${base}/api/config`, { headers: { Origin: ALLOWED_ORIGIN } });
    expect(configRes.status).toBe(200);
    expect(configRes.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
    expect(configRes.headers.get("cache-control")).toBe("no-store");
    const text = await configRes.text();
    expect(text).not.toContain("super-secret-turn-key");
    const config = JSON.parse(text) as {
      turnEnabled: boolean;
      iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
      protocolVersion: number;
    };
    expect(config.turnEnabled).toBe(true);
    expect(config.iceServers).toHaveLength(2);
    expect(config.iceServers[1].username).toMatch(/^\d+:fosi-drop$/);
    expect(config.iceServers[1].credential).toBeTruthy();
    expect(config.protocolVersion).toBe(1);

    const evil = await fetch(`${base}/api/config`, { headers: { Origin: "https://evil.example" } });
    expect(evil.status).toBe(403);

    const missing = await fetch(`${base}/api/does-not-exist`);
    expect(missing.status).toBe(404);
  });

  it("serves a built web app with its own CSP when webDistDir is configured", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "handoff-web-"));
    try {
      mkdirSync(path.join(dir, "assets"));
      writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>Handoff</title>");
      writeFileSync(path.join(dir, "theme.js"), "console.log('theme')");
      writeFileSync(path.join(dir, "assets", "app-abc123.js"), "console.log('app')");

      const server = await startServer({ webDistDir: dir });
      const port = (server.httpServer.address() as { port: number }).port;
      const base = `http://127.0.0.1:${port}`;

      const indexRes = await fetch(`${base}/`);
      expect(indexRes.status).toBe(200);
      expect(indexRes.headers.get("content-type")).toContain("text/html");
      expect(indexRes.headers.get("cache-control")).toBe("no-cache");
      const csp = indexRes.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("default-src 'self'");
      expect(csp).not.toContain("default-src 'none'");
      expect(await indexRes.text()).toContain("<title>Handoff</title>");

      // Deep links without a file extension fall back to the SPA shell.
      const deepRes = await fetch(`${base}/some/deep/link`);
      expect(deepRes.status).toBe(200);
      expect(await deepRes.text()).toContain("<title>Handoff</title>");

      const assetRes = await fetch(`${base}/assets/app-abc123.js`);
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get("cache-control")).toContain("immutable");

      const themeRes = await fetch(`${base}/theme.js`);
      expect(themeRes.status).toBe(200);
      expect(themeRes.headers.get("cache-control")).toBe("no-cache");

      const missingRes = await fetch(`${base}/missing.js`);
      expect(missingRes.status).toBe(404);

      // Server endpoints still win over the SPA fallback and keep the API CSP.
      const configRes = await fetch(`${base}/api/config`);
      expect(configRes.status).toBe(200);
      expect(configRes.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(((await configRes.json()) as { turnEnabled: boolean }).turnEnabled).toBe(false);

      const healthRes = await fetch(`${base}/healthz`);
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get("content-security-policy")).toContain("default-src 'none'");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails fast when webDistDir has no index.html", () => {
    const emptyDir = mkdtempSync(path.join(tmpdir(), "handoff-empty-"));
    try {
      expect(() => createSignalingServer(defaultTestConfig({ webDistDir: emptyDir }))).toThrow(/index\.html/);
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it("does not advertise TURN when it is not configured", async () => {
    const server = await startServer();
    const port = (server.httpServer.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/config`);
    const config = (await res.json()) as {
      turnEnabled: boolean;
      iceServers: Array<{ urls: string | string[] }>;
    };
    expect(config.turnEnabled).toBe(false);
    expect(config.iceServers).toEqual([{ urls: ["stun:stun.example.test:3478"] }]);
  });
});

describe("pairing and signaling", () => {
  it("pairs two clients, hashes credentials at rest, and relays SDP/ICE only after pairing", async () => {
    const server = await startServer();
    const port = (server.httpServer.address() as { port: number }).port;
    const host = await connect(`http://127.0.0.1:${port}`);
    const guest = await connect(`http://127.0.0.1:${port}`);

    const created = await createHost(host);
    expect(created.pairing.token.length).toBeGreaterThanOrEqual(32);
    expect(created.pairing.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(created.session.status).toBe("waiting");
    expect(created.session.selfPeerId).toBe(created.peerId);

    // Stored state contains only hashes, never raw pairing credentials.
    const stored = await server.manager.getSession(created.session.id);
    expect(stored).toBeTruthy();
    const storedJson = JSON.stringify(stored);
    expect(storedJson).not.toContain(created.pairing.token);
    expect(storedJson).not.toContain(created.peerToken);
    expect(stored?.pairingTokenHash).not.toBe(created.pairing.token);
    expect(stored?.pairingCodeHash).not.toContain(created.pairing.code);

    const peerJoinedPromise = once<{ session: SessionSnapshot }>(host, "session:peer-joined");
    const joined = await joinGuest(guest, { kind: "token", value: created.pairing.token });
    const peerJoined = await peerJoinedPromise;
    expect(peerJoined.session.status).toBe("pending");
    expect(peerJoined.session.peers).toHaveLength(2);
    expect(peerJoined.session.peers.find((p) => p.id === joined.peerId)?.confirmed).toBe(false);
    expect(joined.session.status).toBe("pending");
    expect(joined.session.selfPeerId).toBe(joined.peerId);
    expect(joined.session.hostPeerId).toBe(created.peerId);

    // Relay must fail before confirmation.
    const early = await emitAck(guest, "signal:relay", {
      sessionId: created.session.id,
      signal: { type: "offer", sdp: "v=0", generation: 1 },
    });
    expect(early.ok).toBe(false);
    if (!early.ok) expect(early.error.code).toBe("NOT_PAIRED");

    const pairedGuestPromise = once<{ session: SessionSnapshot }>(guest, "session:paired");
    const decision = await emitAck<SessionSnapshot>(host, "session:decision", {
      sessionId: created.session.id,
      peerId: joined.peerId,
      decision: "approve",
    });
    expect(decision.ok).toBe(true);
    const pairedGuest = await pairedGuestPromise;
    if (!decision.ok) return;
    expect(decision.data.status).toBe("paired");
    expect(decision.data.pairedAt).toBeTypeOf("number");
    expect(pairedGuest.session.status).toBe("paired");
    expect(pairedGuest.session.selfPeerId).toBe(joined.peerId);
    expect(pairedGuest.session.peers.find((p) => p.id === joined.peerId)?.confirmed).toBe(true);
    expect(JSON.stringify(pairedGuest.session)).not.toContain(created.pairing.token);

    const offer: SignalMessage = { type: "offer", sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n", generation: 1 };
    const offerPromise = once<{ fromPeerId: string; signal: SignalMessage }>(guest, "signal:relayed");
    const relayedOffer = await emitAck(host, "signal:relay", { sessionId: created.session.id, signal: offer });
    expect(relayedOffer.ok).toBe(true);
    expect(await offerPromise).toEqual({ fromPeerId: created.peerId, signal: offer });

    const answer: SignalMessage = { type: "answer", sdp: "v=0\r\n", generation: 1 };
    const answerPromise = once<{ fromPeerId: string; signal: SignalMessage }>(host, "signal:relayed");
    const relayedAnswer = await emitAck(guest, "signal:relay", { sessionId: created.session.id, signal: answer });
    expect(relayedAnswer.ok).toBe(true);
    expect(await answerPromise).toEqual({ fromPeerId: joined.peerId, signal: answer });

    const candidate: SignalMessage = {
      type: "candidate",
      generation: 1,
      candidate: { candidate: "candidate:1 1 udp 1 192.0.2.1 5000 typ host", sdpMid: "0", sdpMLineIndex: 0 },
    };
    const candidatePromise = once<{ signal: SignalMessage }>(guest, "signal:relayed");
    await emitAck(host, "signal:relay", { sessionId: created.session.id, signal: candidate });
    expect((await candidatePromise).signal).toEqual(candidate);
  });

  it("supports manual pairing codes and handles invalid codes, duplicates and full sessions", async () => {
    const server = await startServer();
    const port = (server.httpServer.address() as { port: number }).port;
    const host = await connect(`http://127.0.0.1:${port}`);
    const guest = await connect(`http://127.0.0.1:${port}`);
    const third = await connect(`http://127.0.0.1:${port}`);

    const created = await createHost(host);
    const invalid = await emitAck(guest, "session:join", {
      credential: { kind: "code", value: "ZZZ-ZZZ" },
      displayName: "Guest",
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.code).toBe("INVALID_CREDENTIAL");

    const formatted = `${created.pairing.code.slice(0, 3).toLowerCase()}-${created.pairing.code.slice(3).toLowerCase()}`;
    const joined = await emitAck<SessionJoined>(guest, "session:join", {
      credential: { kind: "code", value: formatted },
      displayName: "Guest",
    });
    expect(joined.ok).toBe(true);

    const duplicateThird = await emitAck(third, "session:join", {
      credential: { kind: "code", value: created.pairing.code },
      displayName: "Third",
    });
    expect(duplicateThird.ok).toBe(false);
    if (!duplicateThird.ok) expect(duplicateThird.error.code).toBe("SESSION_FULL");

    const ownJoin = await emitAck(host, "session:join", {
      credential: { kind: "token", value: created.pairing.token },
      displayName: "Host again",
    });
    expect(ownJoin.ok).toBe(false);
    if (!ownJoin.ok) expect(ownJoin.error.code).toBe("DUPLICATE_JOIN");

    if (!joined.ok) return;
    const approve = await emitAck(host, "session:decision", {
      sessionId: created.session.id,
      peerId: joined.data.peerId,
      decision: "approve",
    });
    expect(approve.ok).toBe(true);

    const late = await emitAck(third, "session:join", {
      credential: { kind: "code", value: created.pairing.code },
      displayName: "Third",
    });
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.error.code).toBe("SESSION_FULL");
  });

  it("rejects unauthorized decisions, cross-session signaling and token guessing", async () => {
    const server = await startServer();
    const port = (server.httpServer.address() as { port: number }).port;
    const hostA = await connect(`http://127.0.0.1:${port}`);
    const guestA = await connect(`http://127.0.0.1:${port}`);
    const hostB = await connect(`http://127.0.0.1:${port}`);
    const guestB = await connect(`http://127.0.0.1:${port}`);
    const stranger = await connect(`http://127.0.0.1:${port}`);

    const { created: createdA, joined: joinedA } = await pair(hostA, guestA);

    const createdB = await createHost(hostB, "send", "Host B");
    const joinedB = await joinGuest(guestB, { kind: "token", value: createdB.pairing.token }, "Guest B");

    // Joiner cannot approve itself or anyone else.
    const selfApprove = await emitAck(guestB, "session:decision", {
      sessionId: createdB.session.id,
      peerId: joinedB.peerId,
      decision: "approve",
    });
    expect(selfApprove.ok).toBe(false);
    if (!selfApprove.ok) expect(selfApprove.error.code).toBe("NOT_AUTHORIZED");

    // Paired peer cannot inject signaling into another session.
    const injected = await emitAck(guestA, "signal:relay", {
      sessionId: createdB.session.id,
      signal: { type: "offer", sdp: "v=0", generation: 1 },
    });
    expect(injected.ok).toBe(false);
    if (!injected.ok) expect(injected.error.code).toBe("NOT_AUTHORIZED");

    // Unpaired session cannot relay.
    const unpaired = await emitAck(hostB, "signal:relay", {
      sessionId: createdB.session.id,
      signal: { type: "offer", sdp: "v=0", generation: 1 },
    });
    expect(unpaired.ok).toBe(false);
    if (!unpaired.ok) expect(unpaired.error.code).toBe("NOT_PAIRED");

    // Wrong session id on leave is rejected.
    const wrongLeave = await emitAck(guestA, "session:leave", { sessionId: createdB.session.id });
    expect(wrongLeave.ok).toBe(false);
    if (!wrongLeave.ok) expect(wrongLeave.error.code).toBe("NOT_AUTHORIZED");

    // Resume guessing.
    const fakeSession = await emitAck(stranger, "session:resume", {
      sessionId: "nonexistent-session-id-123456",
      peerId: joinedA.peerId,
      peerToken: joinedA.peerToken,
    });
    expect(fakeSession.ok).toBe(false);
    if (!fakeSession.ok) expect(fakeSession.error.code).toBe("SESSION_NOT_FOUND");

    const wrongToken = await emitAck(stranger, "session:resume", {
      sessionId: createdA.session.id,
      peerId: joinedA.peerId,
      peerToken: "x".repeat(43),
    });
    expect(wrongToken.ok).toBe(false);
    if (!wrongToken.ok) expect(wrongToken.error.code).toBe("NOT_AUTHORIZED");

    // Rejection removes the pending joiner and clears their session context.
    const rejectedPromise = once<{ peerId: string }>(guestB, "session:rejected");
    const reject = await emitAck<SessionSnapshot>(hostB, "session:decision", {
      sessionId: createdB.session.id,
      peerId: joinedB.peerId,
      decision: "reject",
    });
    expect(reject.ok).toBe(true);
    if (reject.ok) {
      expect(reject.data.status).toBe("waiting");
      expect(reject.data.peers).toHaveLength(1);
    }
    expect((await rejectedPromise).peerId).toBe(joinedB.peerId);
    const afterReject = await emitAck(guestB, "signal:relay", {
      sessionId: createdB.session.id,
      signal: { type: "offer", sdp: "v=0", generation: 1 },
    });
    expect(afterReject.ok).toBe(false);
    if (!afterReject.ok) expect(afterReject.error.code).toBe("NOT_AUTHORIZED");
  });

  it("rejects invalid payloads and oversized signaling messages", async () => {
    const server = await startServer();
    const port = (server.httpServer.address() as { port: number }).port;
    const host = await connect(`http://127.0.0.1:${port}`);
    const guest = await connect(`http://127.0.0.1:${port}`);

    const badCreate = await emitAck(host, "session:create", {
      displayName: "x".repeat(200),
      intent: "send",
    });
    expect(badCreate.ok).toBe(false);
    if (!badCreate.ok) expect(badCreate.error.code).toBe("INVALID_PAYLOAD");

    const badJoin = await emitAck(guest, "session:join", {
      credential: { kind: "token", value: "short" },
      displayName: "Guest",
    });
    expect(badJoin.ok).toBe(false);
    if (!badJoin.ok) expect(badJoin.error.code).toBe("INVALID_PAYLOAD");

    const { created } = await pair(host, guest);
    const tooBig = await emitAck(host, "signal:relay", {
      sessionId: created.session.id,
      signal: { type: "offer", sdp: "x".repeat(21_000), generation: 1 },
    });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.error.code).toBe("SIGNAL_TOO_LARGE");

    const overSchema = await emitAck(host, "signal:relay", {
      sessionId: created.session.id,
      signal: { type: "offer", sdp: "x".repeat(24_001), generation: 1 },
    });
    expect(overSchema.ok).toBe(false);
    if (!overSchema.ok) expect(overSchema.error.code).toBe("INVALID_PAYLOAD");

    const badGeneration = await emitAck(host, "signal:relay", {
      sessionId: created.session.id,
      signal: { type: "offer", sdp: "v=0", generation: 0 },
    });
    expect(badGeneration.ok).toBe(false);
    if (!badGeneration.ok) expect(badGeneration.error.code).toBe("INVALID_PAYLOAD");
  });
});

describe("reconnection, leave and expiry", () => {
  it("resumes a peer with its peer token and retires duplicate live sockets", async () => {
    const server = await startServer({ disconnectGraceMs: 600 });
    const port = (server.httpServer.address() as { port: number }).port;
    const host = await connect(`http://127.0.0.1:${port}`);
    const guest = await connect(`http://127.0.0.1:${port}`);
    const { created, joined } = await pair(host, guest);

    const offlinePromise = once<{ peerId: string }>(host, "session:peer-offline");
    guest.disconnect();
    expect((await offlinePromise).peerId).toBe(joined.peerId);

    const reconnectedPromise = once<{ session: SessionSnapshot; peerId: string }>(host, "session:peer-reconnected");
    const guest2 = await connect(`http://127.0.0.1:${port}`);
    const resumed = await emitAck<SessionJoined>(guest2, "session:resume", {
      sessionId: created.session.id,
      peerId: joined.peerId,
      peerToken: joined.peerToken,
    });
    expect(resumed.ok).toBe(true);
    if (resumed.ok) {
      expect(resumed.data.session.status).toBe("paired");
      expect(resumed.data.session.peers.every((peer) => peer.connected)).toBe(true);
    }
    const reconnected = await reconnectedPromise;
    expect(reconnected.peerId).toBe(joined.peerId);
    expect(reconnected.session.peers).toHaveLength(2);

    // A second live socket with the same credentials takes over; the old one is retired.
    const guest2Expired = once<{ reason: string }>(guest2, "session:expired");
    const guest3 = await connect(`http://127.0.0.1:${port}`);
    const takeover = await emitAck<SessionJoined>(guest3, "session:resume", {
      sessionId: created.session.id,
      peerId: joined.peerId,
      peerToken: joined.peerToken,
    });
    expect(takeover.ok).toBe(true);
    expect((await guest2Expired).reason).toBe("ended");

    const answer: SignalMessage = { type: "answer", sdp: "v=0\r\n", generation: 2 };
    const relayPromise = once<{ fromPeerId: string; signal: SignalMessage }>(host, "signal:relayed");
    const relayed = await emitAck(guest3, "signal:relay", { sessionId: created.session.id, signal: answer });
    expect(relayed.ok).toBe(true);
    expect((await relayPromise).fromPeerId).toBe(joined.peerId);
  });

  it("ends the session when a peer leaves", async () => {
    const server = await startServer();
    const port = (server.httpServer.address() as { port: number }).port;
    const host = await connect(`http://127.0.0.1:${port}`);
    const guest = await connect(`http://127.0.0.1:${port}`);
    const { created, joined } = await pair(host, guest);

    const hostExpired = once<{ sessionId: string; reason: string }>(host, "session:expired");
    const leave = await emitAck(guest, "session:leave", { sessionId: created.session.id });
    expect(leave).toEqual({ ok: true, data: { left: true } });
    expect(await hostExpired).toEqual({ sessionId: created.session.id, reason: "ended" });

    const resume = await emitAck(guest, "session:resume", {
      sessionId: created.session.id,
      peerId: joined.peerId,
      peerToken: joined.peerToken,
    });
    expect(resume.ok).toBe(false);
    if (!resume.ok) expect(resume.error.code).toBe("SESSION_NOT_FOUND");
  });

  it("removes an unconfirmed joiner after the grace period and allows a new joiner", async () => {
    const server = await startServer({ disconnectGraceMs: 60 });
    const port = (server.httpServer.address() as { port: number }).port;
    const host = await connect(`http://127.0.0.1:${port}`);
    const guest1 = await connect(`http://127.0.0.1:${port}`);
    const guest2 = await connect(`http://127.0.0.1:${port}`);

    const created = await createHost(host);
    const joined1 = await joinGuest(guest1, { kind: "token", value: created.pairing.token }, "Guest One");
    const peerLeftPromise = once<{ session: SessionSnapshot; peerId: string }>(host, "session:peer-left");
    guest1.disconnect();
    const left = await peerLeftPromise;
    expect(left.peerId).toBe(joined1.peerId);
    expect(left.session.status).toBe("waiting");
    expect(left.session.peers).toHaveLength(1);

    const joined2 = await joinGuest(guest2, { kind: "code", value: created.pairing.code }, "Guest Two");
    const paired2 = once(guest2, "session:paired");
    const approve = await emitAck(host, "session:decision", {
      sessionId: created.session.id,
      peerId: joined2.peerId,
      decision: "approve",
    });
    expect(approve.ok).toBe(true);
    await paired2;

    // Losing a peer after pairing ends the session after the grace period.
    const hostExpired = once<{ reason: string }>(host, "session:expired", 2000);
    guest2.disconnect();
    expect((await hostExpired).reason).toBe("ended");
  });

  it("expires unpaired sessions after the pairing TTL but keeps paired sessions alive", async () => {
    const server = await startServer({ sessionTtlMs: 80, pairedSessionTtlMs: 5000 });
    const port = (server.httpServer.address() as { port: number }).port;
    const host = await connect(`http://127.0.0.1:${port}`);
    const lateGuest = await connect(`http://127.0.0.1:${port}`);

    const created = await createHost(host);
    const expiredPromise = once<{ sessionId: string; reason: string }>(host, "session:expired");
    await sleep(110);
    expect(await server.manager.sweep()).toBe(1);
    expect(await expiredPromise).toEqual({ sessionId: created.session.id, reason: "expired" });

    const joinLate = await emitAck(lateGuest, "session:join", {
      credential: { kind: "token", value: created.pairing.token },
      displayName: "Late Guest",
    });
    expect(joinLate.ok).toBe(false);

    // Paired sessions use the longer paired TTL.
    const host2 = await connect(`http://127.0.0.1:${port}`);
    const guest2 = await connect(`http://127.0.0.1:${port}`);
    const paired = await pair(host2, guest2);
    await sleep(110);
    await server.manager.sweep();
    const stillThere = await server.manager.getSession(paired.created.session.id);
    expect(stillThere?.status).toBe("paired");
    const relay = await emitAck(host2, "signal:relay", {
      sessionId: paired.created.session.id,
      signal: { type: "offer", sdp: "v=0", generation: 1 },
    });
    expect(relay.ok).toBe(true);
  });
});

describe("abuse resistance", () => {
  it("rate limits pairing attempts and bounds session capacity", async () => {
    const server = await startServer({ rateLimit: { windowMs: 60_000, maxEvents: 500, maxJoins: 3, maxCreates: 100 } });
    const port = (server.httpServer.address() as { port: number }).port;
    const host = await connect(`http://127.0.0.1:${port}`);
    const guest = await connect(`http://127.0.0.1:${port}`);
    await createHost(host);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = await emitAck(guest, "session:join", {
        credential: { kind: "code", value: "AAAAAA" },
        displayName: "Guest",
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe("INVALID_CREDENTIAL");
    }
    const limited = await emitAck(guest, "session:join", {
      credential: { kind: "code", value: "AAAAAA" },
      displayName: "Guest",
    });
    expect(limited.ok).toBe(false);
    if (!limited.ok) expect(limited.error.code).toBe("RATE_LIMITED");

    const smallServer = await startServer({ maxSessions: 10, rateLimit: { windowMs: 60_000, maxEvents: 500, maxJoins: 100, maxCreates: 100 } });
    const smallPort = (smallServer.httpServer.address() as { port: number }).port;
    const creator = await connect(`http://127.0.0.1:${smallPort}`);
    for (let i = 0; i < 10; i += 1) await createHost(creator, "send", `Host ${i}`);
    const busy = await emitAck(creator, "session:create", {
      displayName: "One too many",
      intent: "send",
    });
    expect(busy.ok).toBe(false);
    if (!busy.ok) expect(busy.error.code).toBe("SERVER_BUSY");
  });

  it("rejects disallowed Origins and enforces the per-IP connection limit", async () => {
    const server = await startServer();
    const port = (server.httpServer.address() as { port: number }).port;
    await expect(connect(`http://127.0.0.1:${port}`, "https://evil.example")).rejects.toThrow();
    const allowed = await connect(`http://127.0.0.1:${port}`);
    expect(allowed.connected).toBe(true);

    const limitedServer = await startServer({ maxConnectionsPerIp: 1 });
    const limitedPort = (limitedServer.httpServer.address() as { port: number }).port;
    const first = await connect(`http://127.0.0.1:${limitedPort}`);
    await expect(connect(`http://127.0.0.1:${limitedPort}`)).rejects.toThrow(/Connection limit reached/);
    first.disconnect();
    await sleep(80);
    const third = await connect(`http://127.0.0.1:${limitedPort}`);
    expect(third.connected).toBe(true);
  });
});
