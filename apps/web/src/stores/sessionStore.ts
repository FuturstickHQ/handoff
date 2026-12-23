import { create } from "zustand";
import type {
  Ack,
  DeviceInfo,
  PeerRole,
  PublicPeer,
  SessionCreated,
  SessionIntent,
  SessionJoined,
  SessionResumed,
  SessionSnapshot,
  SignalMessage,
} from "@fosi-drop/protocol";
import { FileReceiver, FileSender, type TransferSnapshot } from "@fosi-drop/transfer-engine";
import { detectCoarseDevice, errorMessage } from "@fosi-drop/shared";
import { getClientConfig, type ClientConfig } from "../lib/config";
import {
  connectSocket,
  emitWithAck,
  getSocket,
  socketErrorMessage,
  type AppSocket,
} from "../lib/socket";
import { getTransferStore } from "../lib/transferStore";
import {
  saveAllWithDirectoryPicker,
  saveAllWithDownloads,
  saveWithDownload,
  saveWithPicker,
  supportsDirectoryPicker,
  supportsFileSystemAccess,
  type SaveAllItem,
  type SaveOutcome,
} from "../lib/save";
import { WebRtcLink, type ConnectionPath, type LinkState } from "../lib/webrtc";
import { resolveDisplayName } from "./settingsStore";

export type SessionPhase = "idle" | "connecting" | "waiting" | "pending" | "paired" | "ended" | "error";
export type SignalingState = "idle" | "connecting" | "connected" | "reconnecting" | "disconnected";

export interface PairingInfo {
  token: string;
  code: string;
  expiresAt: number;
}

export interface PairingCredential {
  kind: "token" | "code";
  value: string;
}

export interface ConnectionInfo {
  link: LinkState;
  path: ConnectionPath;
  channelOpen: boolean;
}

export interface SessionState {
  booted: boolean;
  config: ClientConfig | null;
  phase: SessionPhase;
  session: SessionSnapshot | null;
  selfPeerId: string | null;
  peerToken: string | null;
  pairing: PairingInfo | null;
  error: string | null;
  endReason: string | null;
  busy: boolean;
  signaling: SignalingState;
  connection: ConnectionInfo;
  transfer: TransferSnapshot;
  transferError: string | null;
  peerOffline: boolean;
}

const IDLE_TRANSFER: TransferSnapshot = {
  transferId: null,
  role: "sender",
  status: "idle",
  files: [],
  totalBytes: 0,
  bytesTransferred: 0,
  createdAt: null,
  paused: false,
  canRetry: false,
};

const IDLE_CONNECTION: ConnectionInfo = { link: "idle", path: "unknown", channelOpen: false };
const SESSION_STORAGE_KEY = "fosi-drop-session";
const OFFER_WATCHDOG_MS = 12_000;

interface PersistedSession {
  sessionId: string;
  peerId: string;
  peerToken: string;
  pairing: PairingInfo | null;
}

export const useSessionStore = create<SessionState>(() => ({
  booted: false,
  config: null,
  phase: "idle",
  session: null,
  selfPeerId: null,
  peerToken: null,
  pairing: null,
  error: null,
  endReason: null,
  busy: false,
  signaling: "idle",
  connection: IDLE_CONNECTION,
  transfer: IDLE_TRANSFER,
  transferError: null,
  peerOffline: false,
}));

/* ─────────────────────────── Non-reactive runtime ─────────────────────────── */

let initialized = false;
let socket: AppSocket | null = null;
let link: WebRtcLink | null = null;
let sender: FileSender | null = null;
let receiver: FileReceiver | null = null;
let resumeInFlight = false;
let offerWatchdog: ReturnType<typeof setTimeout> | null = null;
let offerRetryTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let sessionEpoch = 0;

/* ─────────────────────────── Persistence helpers ─────────────────────────── */

function readPersisted(): PersistedSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedSession>;
    if (
      typeof parsed.sessionId !== "string" ||
      typeof parsed.peerId !== "string" ||
      typeof parsed.peerToken !== "string"
    ) {
      return null;
    }
    const pairing =
      parsed.pairing &&
      typeof parsed.pairing.token === "string" &&
      typeof parsed.pairing.code === "string" &&
      typeof parsed.pairing.expiresAt === "number"
        ? { token: parsed.pairing.token, code: parsed.pairing.code, expiresAt: parsed.pairing.expiresAt }
        : null;
    return { sessionId: parsed.sessionId, peerId: parsed.peerId, peerToken: parsed.peerToken, pairing };
  } catch {
    return null;
  }
}

function writePersisted(value: PersistedSession | null): void {
  try {
    if (value) sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(value));
    else sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Private browsing or full storage: persistence is best-effort.
  }
}

function persistFromState(): void {
  const state = useSessionStore.getState();
  if (!state.session || !state.selfPeerId || !state.peerToken) return;
  writePersisted({
    sessionId: state.session.id,
    peerId: state.selfPeerId,
    peerToken: state.peerToken,
    pairing: state.session.status === "paired" ? null : state.pairing,
  });
}

export function hasPersistedSession(): boolean {
  return readPersisted() !== null;
}

/* ─────────────────────────── Derived helpers ─────────────────────────── */

export function selfPeerFrom(state: SessionState): PublicPeer | null {
  if (!state.session || !state.selfPeerId) return null;
  return state.session.peers.find((peer) => peer.id === state.selfPeerId) ?? null;
}

export function otherPeerFrom(state: SessionState): PublicPeer | null {
  if (!state.session || !state.selfPeerId) return null;
  return state.session.peers.find((peer) => peer.id !== state.selfPeerId) ?? null;
}

export function roleFrom(state: SessionState): PeerRole | null {
  return selfPeerFrom(state)?.role ?? null;
}

function phaseForStatus(status: SessionSnapshot["status"]): SessionPhase {
  if (status === "paired") return "paired";
  if (status === "pending") return "pending";
  return "waiting";
}

function hasOfflinePeer(snapshot: SessionSnapshot): boolean {
  return snapshot.peers.some((peer) => peer.id !== snapshot.selfPeerId && !peer.connected);
}

function currentDeviceInfo(): DeviceInfo {
  if (typeof navigator === "undefined") return {};
  const coarse = detectCoarseDevice(navigator.userAgent, navigator.maxTouchPoints ?? 0);
  return {
    ...(coarse.browser ? { browser: coarse.browser } : {}),
    ...(coarse.os ? { os: coarse.os } : {}),
    deviceType: coarse.deviceType,
  };
}

function friendlyConnectionError(error: unknown): string {
  const raw = errorMessage(error, "").toLowerCase();
  if (raw.includes("timed out") || raw.includes("timeout")) {
    return "Timed out reaching the signaling server. Check your connection and try again.";
  }
  return "Could not reach the signaling server. Check your connection and try again.";
}

/* ─────────────────────────── Timers ─────────────────────────── */

function clearOfferTimers(): void {
  if (offerWatchdog) {
    clearTimeout(offerWatchdog);
    offerWatchdog = null;
  }
  if (offerRetryTimer) {
    clearTimeout(offerRetryTimer);
    offerRetryTimer = null;
  }
}

function clearReconnectTimer(): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

/* ─────────────────────────── WebRTC + engine wiring ─────────────────────────── */

function updateConnection(patch: Partial<ConnectionInfo>): void {
  useSessionStore.setState((state) => ({ connection: { ...state.connection, ...patch } }));
}

function startOfferWatchdog(): void {
  if (offerWatchdog) clearTimeout(offerWatchdog);
  offerWatchdog = setTimeout(() => {
    offerWatchdog = null;
    const state = useSessionStore.getState();
    const self = selfPeerFrom(state);
    const other = otherPeerFrom(state);
    if (state.phase !== "paired" || !self?.isHost) return;
    if (state.connection.channelOpen) return;
    if (other && !other.connected) return; // wait for peer-reconnected
    startOffer();
  }, OFFER_WATCHDOG_MS);
}

function scheduleOfferRetry(): void {
  if (offerRetryTimer) return;
  offerRetryTimer = setTimeout(() => {
    offerRetryTimer = null;
    const state = useSessionStore.getState();
    const self = selfPeerFrom(state);
    const other = otherPeerFrom(state);
    if (state.phase !== "paired" || !self?.isHost || state.connection.channelOpen) return;
    if (other && !other.connected) return;
    startOffer();
  }, 2000);
}

function ensureLink(): WebRtcLink | null {
  const state = useSessionStore.getState();
  const self = selfPeerFrom(state);
  if (!state.session || !self) return null;
  if (link) return link;
  const iceServers = state.config?.iceServers ?? [];
  const initiator = self.isHost;
  const created = new WebRtcLink({
    initiator,
    iceServers,
    sendSignal: (signal) => {
      void relaySignal(signal);
    },
    onStateChange: (linkState) => {
      if (link !== created) return;
      updateConnection({ link: linkState });
      if (linkState === "connected") {
        if (offerWatchdog) {
          clearTimeout(offerWatchdog);
          offerWatchdog = null;
        }
      }
    },
    onPathChange: (path) => {
      if (link !== created) return;
      updateConnection({ path });
    },
    onChannel: (channel) => {
      if (link !== created) return;
      handleChannel(channel);
    },
    onError: () => {
      if (link !== created) return;
      const current = useSessionStore.getState();
      const self = selfPeerFrom(current);
      if (self?.isHost && current.phase === "paired" && !current.connection.channelOpen) {
        scheduleOfferRetry();
      }
    },
  });
  link = created;
  updateConnection({ link: "idle", path: "unknown", channelOpen: false });
  return created;
}

function handleChannel(channel: RTCDataChannel | null): void {
  if (channel) {
    updateConnection({ channelOpen: true, link: "connected" });
    const engine = ensureEngine();
    engine?.attachChannel(channel);
  } else {
    updateConnection({ channelOpen: false, path: "unknown" });
    sender?.attachChannel(null);
    receiver?.attachChannel(null);
  }
}

function ensureEngine(): FileSender | FileReceiver | null {
  const state = useSessionStore.getState();
  const self = selfPeerFrom(state);
  if (!self) return null;

  if (self.role === "sender") {
    if (sender) return sender;
    receiver?.dispose();
    receiver = null;
    const created = new FileSender();
    created.on("snapshot", (snapshot) => {
      if (sender === created) useSessionStore.setState({ transfer: snapshot });
    });
    created.on("error", (event) => {
      if (sender === created) useSessionStore.setState({ transferError: event.message });
    });
    created.on("completed", () => {
      if (sender === created) useSessionStore.setState({ transferError: null });
    });
    sender = created;
    useSessionStore.setState({ transfer: created.getSnapshot() });
    return created;
  }

  if (receiver) return receiver;
  sender?.dispose();
  sender = null;
  const created = new FileReceiver({ store: getTransferStore() });
  created.on("snapshot", (snapshot) => {
    if (receiver === created) useSessionStore.setState({ transfer: snapshot });
  });
  created.on("error", (event) => {
    // Malformed frames are ignored by the engine; only surface actionable errors.
    if (receiver === created && !(event.code === "protocol" && event.recoverable)) {
      useSessionStore.setState({ transferError: event.message });
    }
  });
  created.on("completed", () => {
    if (receiver === created) useSessionStore.setState({ transferError: null });
  });
  receiver = created;
  useSessionStore.setState({ transfer: created.getSnapshot() });
  return created;
}

function startOffer(): void {
  const state = useSessionStore.getState();
  if (state.phase !== "paired") return;
  const self = selfPeerFrom(state);
  if (!self?.isHost) return;
  const current = ensureLink();
  if (!current) return;
  startOfferWatchdog();
  void current.offer();
}

/** Called when the session becomes paired (both sides). */
function onPaired(): void {
  const state = useSessionStore.getState();
  const self = selfPeerFrom(state);
  if (!self) return;
  ensureEngine();
  if (self.isHost) {
    const current = ensureLink();
    // Avoid duplicate offers when both the socket event and the ack arrive.
    if (current && current.currentGeneration === 0) startOffer();
  }
}

async function relaySignal(signal: SignalMessage): Promise<void> {
  const state = useSessionStore.getState();
  const sessionId = state.session?.id;
  if (!sessionId) return;
  const target = socket;
  if (!target) return;
  const epoch = sessionEpoch;
  const response = await emitWithAck<{ relayed: true }>(target, "signal:relay", { sessionId, signal });
  if (epoch !== sessionEpoch) return;
  if (response.ok) return;
  if (response.error.code === "PEER_OFFLINE" || response.error.code === "NOT_PAIRED") {
    // Expected while a peer is reconnecting; the host re-offers once it returns.
    return;
  }
  if (
    response.error.code === "SESSION_NOT_FOUND" ||
    response.error.code === "SESSION_EXPIRED" ||
    response.error.code === "NOT_AUTHORIZED"
  ) {
    const current = useSessionStore.getState();
    if (current.session?.id === sessionId && current.phase !== "idle" && current.phase !== "ended") {
      endSession(
        response.error.code === "SESSION_EXPIRED"
          ? "This session has expired."
          : "The session has ended.",
      );
    }
  }
}

function handleRelayedSignal(fromPeerId: string, signal: SignalMessage): void {
  const state = useSessionStore.getState();
  if (state.phase !== "paired") return;
  const other = otherPeerFrom(state);
  if (!other || other.id !== fromPeerId) return;
  const current = ensureLink();
  if (!current) return;
  void current.handleSignal(signal);
}

/* ─────────────────────────── Runtime cleanup ─────────────────────────── */

function cleanupRuntime(options: { cancelTransfer: boolean }): void {
  sessionEpoch += 1;
  clearOfferTimers();
  clearReconnectTimer();
  if (options.cancelTransfer) {
    try {
      sender?.cancel();
    } catch {
      // Ignore.
    }
    if (receiver) void receiver.cancel().catch(() => undefined);
  }
  sender?.dispose();
  sender = null;
  receiver?.dispose();
  receiver = null;
  link?.destroy();
  link = null;
  updateConnection({ link: "idle", path: "unknown", channelOpen: false });
}

function endSession(reason: string): void {
  cleanupRuntime({ cancelTransfer: true });
  writePersisted(null);
  useSessionStore.setState({
    phase: "ended",
    session: null,
    selfPeerId: null,
    peerToken: null,
    pairing: null,
    error: null,
    endReason: reason,
    peerOffline: false,
    transfer: IDLE_TRANSFER,
    transferError: null,
    busy: false,
  });
}

/* ─────────────────────────── Session snapshot application ─────────────────────────── */

function applySessionSnapshot(snapshot: SessionSnapshot): void {
  const state = useSessionStore.getState();
  if (state.session && state.session.id !== snapshot.id) return;
  const phase = phaseForStatus(snapshot.status);
  useSessionStore.setState({
    session: snapshot,
    selfPeerId: snapshot.selfPeerId,
    phase,
    error: null,
    peerOffline: hasOfflinePeer(snapshot),
    pairing: phase === "paired" ? null : state.pairing,
  });
  persistFromState();
}

/* ─────────────────────────── Resume / reconnect ─────────────────────────── */

async function attemptResume(): Promise<void> {
  if (resumeInFlight) return;
  const state = useSessionStore.getState();
  const persisted = readPersisted();
  if (!persisted) return;
  if (state.phase === "idle" || state.phase === "ended" || state.phase === "error") return;
  if (state.session && state.session.id !== persisted.sessionId) return;
  const target = socket;
  if (!target || !target.connected) return;

  resumeInFlight = true;
  const epoch = sessionEpoch;
  try {
    const response = await emitWithAck<SessionResumed>(target, "session:resume", {
      sessionId: persisted.sessionId,
      peerId: persisted.peerId,
      peerToken: persisted.peerToken,
    });
    if (epoch !== sessionEpoch) return;
    if (!response.ok) {
      if (
        response.error.code === "SESSION_NOT_FOUND" ||
        response.error.code === "SESSION_EXPIRED" ||
        response.error.code === "NOT_AUTHORIZED"
      ) {
        endSession(
          response.error.code === "SESSION_EXPIRED"
            ? "This session has expired. Start a new one to continue."
            : "This session has ended. Start a new one to continue.",
        );
      }
      return;
    }
    const data = response.data;
    const pairing = data.session.status === "paired" ? null : (state.pairing ?? persisted.pairing);
    useSessionStore.setState({
      session: data.session,
      selfPeerId: data.peerId,
      peerToken: data.peerToken,
      pairing,
      phase: phaseForStatus(data.session.status),
      error: null,
      endReason: null,
      peerOffline: hasOfflinePeer(data.session),
    });
    writePersisted({
      sessionId: data.session.id,
      peerId: data.peerId,
      peerToken: data.peerToken,
      pairing,
    });

    if (data.session.status === "paired") {
      ensureEngine();
      const self = selfPeerFrom(useSessionStore.getState());
      if (self?.isHost) startOffer();
    }
  } catch {
    // Network hiccup; the next socket "connect" event will retry.
  } finally {
    resumeInFlight = false;
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    const state = useSessionStore.getState();
    if (state.phase === "idle" || state.phase === "ended" || state.phase === "error") return;
    const target = socket;
    if (target && !target.connected) target.connect();
  }, 1500);
}

/* ─────────────────────────── Socket wiring ─────────────────────────── */

function setupSocket(target: AppSocket): void {
  target.on("connect", () => {
    useSessionStore.setState({ signaling: "connected" });
    void attemptResume();
  });

  target.on("disconnect", (reason) => {
    const active = target.active;
    useSessionStore.setState({ signaling: active ? "reconnecting" : "disconnected" });
    const state = useSessionStore.getState();
    if (state.phase === "idle" || state.phase === "ended" || state.phase === "error") return;
    if (!active || reason === "io server disconnect") scheduleReconnect();
  });

  target.on("connect_error", () => {
    const state = useSessionStore.getState();
    if (state.signaling === "connected") return;
    useSessionStore.setState({ signaling: "reconnecting" });
  });

  target.on("session:peer-joined", ({ session }) => {
    applySessionSnapshot(session);
  });

  target.on("session:paired", ({ session }) => {
    applySessionSnapshot(session);
    if (useSessionStore.getState().phase === "paired") onPaired();
  });

  target.on("session:peer-offline", ({ peerId }) => {
    const state = useSessionStore.getState();
    if (!state.session) return;
    const updated: SessionSnapshot = {
      ...state.session,
      peers: state.session.peers.map((peer) =>
        peer.id === peerId ? { ...peer, connected: false } : peer,
      ),
    };
    useSessionStore.setState({ session: updated, peerOffline: peerId !== state.selfPeerId });
  });

  target.on("session:peer-reconnected", ({ session }) => {
    applySessionSnapshot(session);
    const state = useSessionStore.getState();
    const self = selfPeerFrom(state);
    if (state.phase === "paired" && self?.isHost) {
      // The other device came back (possibly with a fresh page): negotiate anew.
      startOffer();
    }
  });

  target.on("session:peer-left", ({ session }) => {
    const state = useSessionStore.getState();
    if (!state.session || state.session.id !== session.id) return;
    if (state.phase === "pending" && selfPeerFrom(state)?.isHost) {
      applySessionSnapshot(session);
    }
  });

  target.on("session:rejected", () => {
    const state = useSessionStore.getState();
    if (state.phase !== "pending") return;
    const self = selfPeerFrom(state);
    if (self?.isHost) return;
    endSession("The other device declined your request to connect. No files were transferred.");
  });

  target.on("session:expired", ({ sessionId, reason }) => {
    const state = useSessionStore.getState();
    if (!state.session || state.session.id !== sessionId) return;
    if (state.phase === "idle" || state.phase === "ended") return;
    let message: string;
    if (reason === "ended") {
      message = "The other device left, so the session has ended.";
    } else if (state.phase === "waiting" || state.phase === "pending") {
      message = "This pairing code has expired. Create a new session to try again.";
    } else {
      message = "This session has expired. Start a new one to continue.";
    }
    endSession(message);
  });

  target.on("signal:relayed", ({ fromPeerId, signal }) => {
    handleRelayedSignal(fromPeerId, signal);
  });
}

/* ─────────────────────────── Public actions ─────────────────────────── */

export async function initSession(): Promise<void> {
  if (initialized) return;
  initialized = true;
  const persisted = readPersisted();
  useSessionStore.setState({
    signaling: "connecting",
    ...(persisted ? { phase: "connecting" as const } : {}),
  });

  // Best-effort cleanup of abandoned partial transfers from earlier visits.
  void getTransferStore()
    .pruneStaleTransfers()
    .catch(() => undefined);

  const config = await getClientConfig().catch(() => null);
  if (config) useSessionStore.setState({ config });

  socket = getSocket();
  setupSocket(socket);

  try {
    await connectSocket();
    useSessionStore.setState({ booted: true });
  } catch {
    useSessionStore.setState({ booted: true, signaling: "reconnecting" });
    if (persisted) {
      endSession("Could not reach the signaling server. Check your connection, then try again.");
    }
  }
}

async function ensureConfig(): Promise<ClientConfig> {
  const existing = useSessionStore.getState().config;
  if (existing) return existing;
  const config = await getClientConfig();
  useSessionStore.setState({ config });
  return config;
}

export async function createSession(intent: SessionIntent): Promise<boolean> {
  const state = useSessionStore.getState();
  if (state.busy) return false;
  useSessionStore.setState({ busy: true, error: null, endReason: null });
  try {
    await ensureConfig();
    const sock = await connectSocket();
    const response = await emitWithAck<SessionCreated>(sock, "session:create", {
      displayName: resolveDisplayName(),
      intent,
      device: currentDeviceInfo(),
    });
    if (!response.ok) {
      useSessionStore.setState({ error: socketErrorMessage(response.error.code, response.error.message) });
      return false;
    }
    const data = response.data;
    cleanupRuntime({ cancelTransfer: true });
    writePersisted(null);
    useSessionStore.setState({
      phase: "waiting",
      session: data.session,
      selfPeerId: data.peerId,
      peerToken: data.peerToken,
      pairing: data.pairing,
      error: null,
      endReason: null,
      peerOffline: false,
      transfer: IDLE_TRANSFER,
      transferError: null,
      connection: IDLE_CONNECTION,
    });
    persistFromState();
    return true;
  } catch (error) {
    useSessionStore.setState({ error: friendlyConnectionError(error) });
    return false;
  } finally {
    useSessionStore.setState({ busy: false });
  }
}

export async function joinSession(credential: PairingCredential): Promise<boolean> {
  const state = useSessionStore.getState();
  if (state.busy) return false;
  useSessionStore.setState({ busy: true, error: null, endReason: null });
  try {
    await ensureConfig();
    const sock = await connectSocket();
    const response = await emitWithAck<SessionJoined>(sock, "session:join", {
      credential,
      displayName: resolveDisplayName(),
      device: currentDeviceInfo(),
    });
    if (!response.ok) {
      useSessionStore.setState({ error: socketErrorMessage(response.error.code, response.error.message) });
      return false;
    }
    const data = response.data;
    cleanupRuntime({ cancelTransfer: true });
    writePersisted(null);
    useSessionStore.setState({
      phase: phaseForStatus(data.session.status),
      session: data.session,
      selfPeerId: data.peerId,
      peerToken: data.peerToken,
      pairing: null,
      error: null,
      endReason: null,
      peerOffline: hasOfflinePeer(data.session),
      transfer: IDLE_TRANSFER,
      transferError: null,
      connection: IDLE_CONNECTION,
    });
    persistFromState();
    if (data.session.status === "paired") onPaired();
    return true;
  } catch (error) {
    useSessionStore.setState({ error: friendlyConnectionError(error) });
    return false;
  } finally {
    useSessionStore.setState({ busy: false });
  }
}

export async function decideJoin(peerId: string, decision: "approve" | "reject"): Promise<void> {
  const state = useSessionStore.getState();
  if (!state.session || state.busy) return;
  useSessionStore.setState({ busy: true, error: null });
  try {
    const response = await emitWithAck<SessionSnapshot>(getSocket(), "session:decision", {
      sessionId: state.session.id,
      peerId,
      decision,
    });
    if (!response.ok) {
      useSessionStore.setState({ error: socketErrorMessage(response.error.code, response.error.message) });
      return;
    }
    applySessionSnapshot(response.data);
    if (response.data.status === "paired") onPaired();
  } catch (error) {
    useSessionStore.setState({ error: friendlyConnectionError(error) });
  } finally {
    useSessionStore.setState({ busy: false });
  }
}

export async function leaveSession(): Promise<void> {
  const state = useSessionStore.getState();
  const sessionId = state.session?.id;
  // If the receiver finished but the user leaves, remove the temporary copy
  // so it does not linger in browser storage. They are warned in the UI.
  if (receiver && state.transfer.status === "completed") {
    try {
      await receiver.clearCompleted();
    } catch {
      // Best effort.
    }
  }
  cleanupRuntime({ cancelTransfer: true });
  writePersisted(null);
  useSessionStore.setState({
    phase: "idle",
    session: null,
    selfPeerId: null,
    peerToken: null,
    pairing: null,
    error: null,
    endReason: null,
    peerOffline: false,
    transfer: IDLE_TRANSFER,
    transferError: null,
    busy: false,
  });
  if (sessionId && socket?.connected) {
    try {
      await emitWithAck(getSocket(), "session:leave", { sessionId }, 3000);
    } catch {
      // Leaving locally succeeded even if the notification failed.
    }
  }
}

/** Clears an error or end notice (for example after navigating home). */
export function clearNotices(): void {
  const state = useSessionStore.getState();
  if (state.phase === "ended") {
    useSessionStore.setState({ phase: "idle", endReason: null, error: null });
  } else if (state.error) {
    useSessionStore.setState({ error: null });
  }
}

export function dismissTransferError(): void {
  useSessionStore.setState({ transferError: null });
}

/* ─────────────────────────── Transfer actions ─────────────────────────── */

export async function startSendingFiles(files: File[]): Promise<void> {
  const state = useSessionStore.getState();
  if (state.phase !== "paired") return;
  const self = selfPeerFrom(state);
  if (!self || self.role !== "sender") return;
  ensureEngine();
  if (!sender) return;
  useSessionStore.setState({ transferError: null });
  try {
    await sender.start(files);
  } catch (error) {
    useSessionStore.setState({ transferError: errorMessage(error, "Could not start the transfer.") });
  }
}

export async function acceptIncomingTransfer(): Promise<void> {
  if (!receiver) return;
  useSessionStore.setState({ transferError: null });
  await receiver.acceptIncoming();
}

export function rejectIncomingTransfer(): void {
  receiver?.rejectIncoming();
}

export function pauseTransfer(): void {
  if (sender) sender.pause();
  if (receiver) receiver.pause();
}

export function resumeTransfer(): void {
  if (sender) sender.resume();
  if (receiver) receiver.resume();
}

export async function cancelTransfer(): Promise<void> {
  useSessionStore.setState({ transferError: null });
  if (sender) sender.cancel();
  if (receiver) await receiver.cancel();
}

export async function retryFailedFile(fileId: string): Promise<void> {
  useSessionStore.setState({ transferError: null });
  if (sender) sender.retryFile(fileId);
  else if (receiver) await receiver.retryFile(fileId);
}

/**
 * Gives the sender a fresh engine on the existing DataChannel so another
 * transfer can be started without leaving the session. The fresh engine sends
 * a session-reset that tells the receiver to drop stale partial data while
 * keeping any completed (possibly unsaved) files.
 */
export function prepareNewTransfer(): void {
  const state = useSessionStore.getState();
  const self = selfPeerFrom(state);
  if (!self || self.role !== "sender") return;
  const old = sender;
  sender = null;
  old?.dispose();
  useSessionStore.setState({ transferError: null, transfer: IDLE_TRANSFER });
  const next = ensureEngine();
  const channel = link?.dataChannel ?? null;
  if (next && channel) next.attachChannel(channel);
}

/** Removes completed received files from browser storage and resets the receiver. */
export async function clearReceivedTransfer(): Promise<void> {
  if (!receiver) return;
  try {
    await receiver.clearCompleted();
  } catch (error) {
    useSessionStore.setState({ transferError: errorMessage(error, "Could not clear local storage.") });
  }
}

/**
 * Saves one verified file. Uses the streaming File System Access picker when
 * available, otherwise triggers a normal browser download. Must be called
 * from a user gesture.
 */
export async function saveReceivedFile(fileId: string, suggestedName: string): Promise<SaveOutcome> {
  if (!receiver) throw new Error("No received files are available in this session.");
  if (supportsFileSystemAccess()) {
    return saveWithPicker(receiver, fileId, suggestedName);
  }
  await saveWithDownload(receiver, fileId, suggestedName);
  return "saved";
}

/**
 * Saves every verified file. With File System Access support the user picks a
 * destination folder once; otherwise each file is delivered as a browser
 * download.
 */
export async function saveAllReceivedFiles(
  items: SaveAllItem[],
): Promise<{ saved: number; canceled: boolean }> {
  if (!receiver) throw new Error("No received files are available in this session.");
  if (supportsDirectoryPicker()) {
    const outcome = await saveAllWithDirectoryPicker(receiver, items);
    return outcome === "canceled" ? { saved: 0, canceled: true } : { saved: items.length, canceled: false };
  }
  const saved = await saveAllWithDownloads(receiver, items);
  return { saved, canceled: false };
}

/** Test-only reset of module state. */
export function resetSessionStoreForTests(): void {
  cleanupRuntime({ cancelTransfer: true });
  writePersisted(null);
  initialized = false;
  resumeInFlight = false;
  socket = null;
  useSessionStore.setState({
    booted: false,
    config: null,
    phase: "idle",
    session: null,
    selfPeerId: null,
    peerToken: null,
    pairing: null,
    error: null,
    endReason: null,
    busy: false,
    signaling: "idle",
    connection: IDLE_CONNECTION,
    transfer: IDLE_TRANSFER,
    transferError: null,
    peerOffline: false,
  });
}

export type { Ack };
