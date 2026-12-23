import {
  PAIRING_CODE_PATTERN,
  normalizePairingCode,
  type DeviceInfo,
  type PeerRole,
  type SessionCreatePayload,
  type SessionDecisionPayload,
  type SessionErrorCode,
  type SessionIntent,
  type SessionJoinPayload,
  type SessionResumePayload,
  type SessionSnapshot,
  type SessionStatus,
} from "@fosi-drop/protocol";
import type { Logger } from "../logger.js";
import {
  hashPairingCode,
  hashSecret,
  randomPairingCode,
  randomToken,
  safeEqualHex,
} from "../security/crypto.js";
import {
  InMemorySessionStore,
  toSnapshot,
  type PeerRecord,
  type SessionRecord,
  type SessionStore,
} from "./types.js";

export class SessionOperationError extends Error {
  readonly code: SessionErrorCode;

  constructor(code: SessionErrorCode, message: string) {
    super(message);
    this.name = "SessionOperationError";
    this.code = code;
  }
}

export type SessionManagerEvent =
  | { type: "peer-offline"; sessionId: string; peerId: string }
  | { type: "peer-reconnected"; session: SessionRecord; peerId: string }
  | { type: "peer-left"; session: SessionRecord; peerId: string; ended: boolean }
  | { type: "session-expired"; sessionId: string; reason: "expired" | "ended" };

export interface SessionManagerOptions {
  store?: SessionStore;
  sessionTtlMs: number;
  disconnectGraceMs: number;
  pairedSessionTtlMs: number;
  maxSessionPeers: number;
  maxSessions: number;
  now?: () => number;
  logger?: Logger;
}

export interface CreatedSession {
  session: SessionRecord;
  peer: PeerRecord;
  peerToken: string;
  pairing: { token: string; code: string; expiresAt: number };
}

export interface JoinedSession {
  session: SessionRecord;
  peer: PeerRecord;
  peerToken: string;
}

export interface ResumedSession extends JoinedSession {
  previousSocketId: string | null;
}

export interface DecisionResult {
  session: SessionRecord;
  targetPeerId: string;
  approved: boolean;
  targetSocketId: string | null;
}

const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export class SessionManager {
  private readonly store: SessionStore;
  private readonly sessionTtlMs: number;
  private readonly disconnectGraceMs: number;
  private readonly pairedSessionTtlMs: number;
  private readonly maxSessionPeers: number;
  private readonly maxSessions: number;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly listeners = new Set<(event: SessionManagerEvent) => void>();
  private readonly disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: SessionManagerOptions) {
    this.store = options.store ?? new InMemorySessionStore();
    this.sessionTtlMs = options.sessionTtlMs;
    this.disconnectGraceMs = options.disconnectGraceMs;
    this.pairedSessionTtlMs = options.pairedSessionTtlMs;
    this.maxSessionPeers = Math.min(options.maxSessionPeers, 2);
    this.maxSessions = options.maxSessions;
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger ?? silentLogger;
  }

  onEvent(listener: (event: SessionManagerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: SessionManagerEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        this.logger.error("session event listener failed", { error: String(error) });
      }
    }
  }

  startSweep(intervalMs = 2000): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      try {
        this.sweep();
      } catch (error) {
        this.logger.error("session sweep failed", { error: String(error) });
      }
    }, intervalMs);
    this.sweepTimer.unref?.();
  }

  stop(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    for (const timer of this.disconnectTimers.values()) clearTimeout(timer);
    this.disconnectTimers.clear();
    this.listeners.clear();
  }

  get sessionCount(): number {
    return this.store.size() as number;
  }

  private peerTimerKey(sessionId: string, peerId: string): string {
    return `${sessionId}:${peerId}`;
  }

  private clearPeerTimer(sessionId: string, peerId: string): void {
    const key = this.peerTimerKey(sessionId, peerId);
    const timer = this.disconnectTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.disconnectTimers.delete(key);
    }
  }

  private clearSessionTimers(sessionId: string): void {
    const prefix = `${sessionId}:`;
    for (const [key, timer] of [...this.disconnectTimers.entries()]) {
      if (key.startsWith(prefix)) {
        clearTimeout(timer);
        this.disconnectTimers.delete(key);
      }
    }
  }

  /** Hard expiry: pairing window before pairing, long session TTL after pairing. */
  private hardExpiry(session: SessionRecord): number {
    if (session.status === "paired" && session.pairedAt !== null) {
      return session.pairedAt + this.pairedSessionTtlMs;
    }
    return session.expiresAt;
  }

  private async expireSession(session: SessionRecord, reason: "expired" | "ended"): Promise<void> {
    this.clearSessionTimers(session.id);
    await this.store.delete(session.id);
    this.emit({ type: "session-expired", sessionId: session.id, reason });
  }

  private async getActiveSession(sessionId: string): Promise<SessionRecord> {
    const session = await this.store.get(sessionId);
    if (!session) {
      throw new SessionOperationError("SESSION_NOT_FOUND", "This session no longer exists.");
    }
    if (this.now() >= this.hardExpiry(session)) {
      await this.expireSession(session, "expired");
      throw new SessionOperationError("SESSION_EXPIRED", "This session has expired.");
    }
    return session;
  }

  snapshotFor(session: SessionRecord, selfPeerId: string): SessionSnapshot {
    return toSnapshot(session, selfPeerId);
  }

  async createSession(payload: SessionCreatePayload, socketId: string): Promise<CreatedSession> {
    if ((this.store.size() as number) >= this.maxSessions) {
      throw new SessionOperationError("SERVER_BUSY", "The server is at capacity. Please try again shortly.");
    }
    const now = this.now();
    let sessionId = randomToken(18);
    while (await this.store.get(sessionId)) sessionId = randomToken(18);

    const peerToken = randomToken(32);
    const pairingToken = randomToken(32);
    const pairingCode = randomPairingCode();
    const codeSalt = randomToken(8);
    const role: PeerRole = payload.intent === "send" ? "sender" : "receiver";
    const hostPeer: PeerRecord = {
      id: randomToken(12),
      tokenHash: hashSecret(peerToken),
      socketId,
      displayName: payload.displayName,
      device: payload.device as DeviceInfo,
      role,
      isHost: true,
      confirmed: true,
      joinedAt: now,
      connected: true,
    };
    const session: SessionRecord = {
      id: sessionId,
      intent: payload.intent,
      status: "waiting",
      createdAt: now,
      expiresAt: now + this.sessionTtlMs,
      pairedAt: null,
      hostPeerId: hostPeer.id,
      pairingTokenHash: hashSecret(pairingToken),
      pairingCodeHash: hashPairingCode(pairingCode, codeSalt),
      pairingCodeSalt: codeSalt,
      peers: [hostPeer],
    };
    await this.store.set(session);
    this.logger.info("session created", { sessionId, intent: payload.intent, role });
    return {
      session,
      peer: hostPeer,
      peerToken,
      pairing: { token: pairingToken, code: pairingCode, expiresAt: session.expiresAt },
    };
  }

  private credentialMatches(session: SessionRecord, payload: SessionJoinPayload): boolean {
    const credential = payload.credential;
    if (credential.kind === "token") {
      return safeEqualHex(hashSecret(credential.value), session.pairingTokenHash);
    }
    const normalized = normalizePairingCode(credential.value);
    if (!PAIRING_CODE_PATTERN.test(normalized)) return false;
    return safeEqualHex(
      hashPairingCode(normalized, session.pairingCodeSalt),
      session.pairingCodeHash,
    );
  }

  async joinSession(payload: SessionJoinPayload, socketId: string): Promise<JoinedSession> {
    const sessions = await this.store.list();
    const matches = sessions.filter((session) => this.credentialMatches(session, payload));
    if (matches.length === 0) {
      throw new SessionOperationError(
        "INVALID_CREDENTIAL",
        "That pairing code or QR code is invalid or has expired.",
      );
    }
    const now = this.now();
    // Prefer a waiting session with room; otherwise report the most specific error.
    const active = matches.filter((session) => now < this.hardExpiry(session));
    for (const expired of matches.filter((session) => now >= this.hardExpiry(session))) {
      await this.expireSession(expired, "expired");
    }
    if (active.length === 0) {
      throw new SessionOperationError("SESSION_EXPIRED", "This pairing code has expired.");
    }
    const joinable = active.find((session) => session.status === "waiting" && session.peers.length < this.maxSessionPeers);
    const session = joinable ?? active[0]!;
    if (session.peers.some((peer) => peer.socketId === socketId)) {
      throw new SessionOperationError("DUPLICATE_JOIN", "This device is already part of the session.");
    }
    if (session.status !== "waiting" || session.peers.length >= this.maxSessionPeers) {
      throw new SessionOperationError(
        "SESSION_FULL",
        "This session already has two devices. Start a new transfer instead.",
      );
    }
    const host = session.peers.find((peer) => peer.isHost);
    if (!host) {
      await this.expireSession(session, "ended");
      throw new SessionOperationError("SESSION_NOT_FOUND", "This session no longer exists.");
    }

    const peerToken = randomToken(32);
    const role: PeerRole = host.role === "sender" ? "receiver" : "sender";
    const peer: PeerRecord = {
      id: randomToken(12),
      tokenHash: hashSecret(peerToken),
      socketId,
      displayName: payload.displayName,
      device: payload.device as DeviceInfo,
      role,
      isHost: false,
      confirmed: false,
      joinedAt: now,
      connected: true,
    };
    session.peers.push(peer);
    session.status = "pending";
    await this.store.set(session);
    this.logger.info("peer joined session", { sessionId: session.id, role });
    return { session, peer, peerToken };
  }

  async resumeSession(payload: SessionResumePayload, socketId: string): Promise<ResumedSession> {
    const session = await this.getActiveSession(payload.sessionId);
    const peer = session.peers.find((item) => item.id === payload.peerId);
    if (!peer || !safeEqualHex(hashSecret(payload.peerToken), peer.tokenHash)) {
      throw new SessionOperationError("NOT_AUTHORIZED", "Session credentials are not valid.");
    }
    this.clearPeerTimer(session.id, peer.id);
    const previousSocketId = peer.socketId && peer.socketId !== socketId ? peer.socketId : null;
    peer.socketId = socketId;
    peer.connected = true;
    await this.store.set(session);
    this.emit({ type: "peer-reconnected", session, peerId: peer.id });
    return { session, peer, peerToken: payload.peerToken, previousSocketId };
  }

  async decide(
    sessionId: string,
    actorPeerId: string,
    payload: SessionDecisionPayload,
  ): Promise<DecisionResult> {
    if (payload.sessionId !== sessionId) {
      throw new SessionOperationError("NOT_AUTHORIZED", "Session mismatch.");
    }
    const session = await this.getActiveSession(sessionId);
    const actor = session.peers.find((peer) => peer.id === actorPeerId);
    if (!actor || !actor.isHost || actor.id !== session.hostPeerId) {
      throw new SessionOperationError("NOT_AUTHORIZED", "Only the device that created this session can confirm it.");
    }
    if (session.status !== "pending") {
      throw new SessionOperationError("INVALID_STATE", "There is no pending device to confirm.");
    }
    const target = session.peers.find((peer) => peer.id === payload.peerId);
    if (!target || target.isHost) {
      throw new SessionOperationError("PEER_NOT_FOUND", "The device requesting to join is no longer available.");
    }
    if (payload.decision === "approve") {
      target.confirmed = true;
      session.status = "paired";
      session.pairedAt = this.now();
      await this.store.set(session);
      this.logger.info("session paired", { sessionId });
      return { session, targetPeerId: target.id, approved: true, targetSocketId: target.socketId };
    }

    const targetSocketId = target.socketId;
    this.clearPeerTimer(session.id, target.id);
    session.peers = session.peers.filter((peer) => peer.id !== target.id);
    session.status = "waiting";
    await this.store.set(session);
    this.logger.info("join rejected", { sessionId });
    return { session, targetPeerId: target.id, approved: false, targetSocketId };
  }

  async leave(sessionId: string, peerId: string): Promise<{ sessionId: string }> {
    const session = await this.store.get(sessionId);
    if (!session) throw new SessionOperationError("SESSION_NOT_FOUND", "This session no longer exists.");
    const peer = session.peers.find((item) => item.id === peerId);
    if (!peer) throw new SessionOperationError("NOT_AUTHORIZED", "You are not part of this session.");
    this.clearSessionTimers(session.id);
    await this.store.delete(session.id);
    this.emit({ type: "peer-left", session, peerId, ended: true });
    return { sessionId };
  }

  /** Called by the socket layer when a peer's socket disconnects. */
  async disconnect(sessionId: string, peerId: string, socketId: string): Promise<void> {
    const session = await this.store.get(sessionId);
    if (!session) return;
    const peer = session.peers.find((item) => item.id === peerId);
    if (!peer || peer.socketId !== socketId) return;
    peer.socketId = null;
    peer.connected = false;
    await this.store.set(session);
    this.emit({ type: "peer-offline", sessionId, peerId });
    this.schedulePeerTimeout(sessionId, peerId);
  }

  private schedulePeerTimeout(sessionId: string, peerId: string): void {
    this.clearPeerTimer(sessionId, peerId);
    const key = this.peerTimerKey(sessionId, peerId);
    const timer = setTimeout(() => {
      this.disconnectTimers.delete(key);
      void this.handlePeerTimeout(sessionId, peerId).catch((error) => {
        this.logger.error("peer timeout handling failed", { sessionId, error: String(error) });
      });
    }, this.disconnectGraceMs);
    timer.unref?.();
    this.disconnectTimers.set(key, timer);
  }

  private async handlePeerTimeout(sessionId: string, peerId: string): Promise<void> {
    const session = await this.store.get(sessionId);
    if (!session) return;
    const peer = session.peers.find((item) => item.id === peerId);
    if (!peer || peer.connected || peer.socketId !== null) return;

    if (session.status === "pending" && !peer.isHost) {
      // The pending joiner never confirmed; return the session to waiting.
      session.peers = session.peers.filter((item) => item.id !== peerId);
      session.status = "waiting";
      await this.store.set(session);
      this.emit({ type: "peer-left", session, peerId, ended: false });
      return;
    }

    // Host loss or a paired peer timing out ends the 1:1 session.
    this.clearSessionTimers(sessionId);
    await this.store.delete(sessionId);
    this.emit({ type: "peer-left", session, peerId, ended: true });
  }

  /** Removes expired sessions. Exposed for tests and called periodically. */
  async sweep(): Promise<number> {
    const now = this.now();
    const sessions = await this.store.list();
    let removed = 0;
    for (const session of sessions) {
      if (now >= this.hardExpiry(session)) {
        await this.expireSession(session, "expired");
        removed += 1;
      }
    }
    return removed;
  }

  /** Returns the peer record by id for internal socket-layer notifications. */
  async getSession(sessionId: string): Promise<SessionRecord | undefined> {
    return await this.store.get(sessionId);
  }

  /** Validates that a peer belongs to an active, paired session (used for relay). */
  async requirePairedPeer(sessionId: string, peerId: string): Promise<SessionRecord> {
    const session = await this.getActiveSession(sessionId);
    const peer = session.peers.find((item) => item.id === peerId);
    if (!peer) throw new SessionOperationError("NOT_AUTHORIZED", "You are not part of this session.");
    if (session.status !== "paired") {
      throw new SessionOperationError("NOT_PAIRED", "Devices are not paired yet.");
    }
    return session;
  }
}

export type { SessionIntent, SessionStatus };
