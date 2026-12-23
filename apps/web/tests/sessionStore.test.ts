import { beforeEach, describe, expect, it } from "vitest";
import type { SessionSnapshot } from "@fosi-drop/protocol";
import type { TransferSnapshot } from "@fosi-drop/transfer-engine";
import {
  hasPersistedSession,
  otherPeerFrom,
  roleFrom,
  selfPeerFrom,
  useSessionStore,
  type SessionState,
} from "../src/stores/sessionStore";

const snapshot: SessionSnapshot = {
  id: "session-1",
  intent: "send",
  status: "paired",
  createdAt: 1,
  expiresAt: 2,
  pairedAt: 2,
  hostPeerId: "host-1",
  selfPeerId: "guest-1",
  peers: [
    {
      id: "host-1",
      displayName: "Host Laptop",
      device: { browser: "Chrome", os: "Windows", deviceType: "desktop" },
      role: "sender",
      connected: true,
      confirmed: true,
      isHost: true,
    },
    {
      id: "guest-1",
      displayName: "Guest Phone",
      device: { browser: "Safari", os: "iOS / iPadOS", deviceType: "mobile" },
      role: "receiver",
      connected: true,
      confirmed: true,
      isHost: false,
    },
  ],
};

const transfer: TransferSnapshot = {
  transferId: null,
  role: "receiver",
  status: "idle",
  files: [],
  totalBytes: 0,
  bytesTransferred: 0,
  createdAt: null,
  paused: false,
  canRetry: false,
};

function stateWith(overrides: Partial<SessionState>): SessionState {
  return {
    booted: true,
    config: null,
    phase: "paired",
    session: snapshot,
    selfPeerId: "guest-1",
    peerToken: "token",
    pairing: null,
    error: null,
    endReason: null,
    busy: false,
    signaling: "connected",
    connection: { link: "connected", path: "direct", channelOpen: true },
    transfer,
    transferError: null,
    peerOffline: false,
    ...overrides,
  };
}

describe("session helpers", () => {
  it("derives self, peer, and role from the session snapshot", () => {
    const guestState = stateWith({});
    expect(selfPeerFrom(guestState)?.id).toBe("guest-1");
    expect(otherPeerFrom(guestState)?.id).toBe("host-1");
    expect(roleFrom(guestState)).toBe("receiver");

    const hostState = stateWith({ selfPeerId: "host-1" });
    expect(selfPeerFrom(hostState)?.isHost).toBe(true);
    expect(otherPeerFrom(hostState)?.id).toBe("guest-1");
    expect(roleFrom(hostState)).toBe("sender");
  });

  it("returns null when there is no session or self id", () => {
    const empty = stateWith({ session: null, selfPeerId: null });
    expect(selfPeerFrom(empty)).toBeNull();
    expect(otherPeerFrom(empty)).toBeNull();
    expect(roleFrom(empty)).toBeNull();
  });

  it("exposes the initial store shape", () => {
    const state = useSessionStore.getState();
    expect(state.phase).toBe("idle");
    expect(state.connection).toEqual({ link: "idle", path: "unknown", channelOpen: false });
    expect(state.transfer.status).toBe("idle");
    expect(state.peerOffline).toBe(false);
  });
});

describe("hasPersistedSession", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("is false when sessionStorage is empty or malformed", () => {
    expect(hasPersistedSession()).toBe(false);
    sessionStorage.setItem("fosi-drop-session", "{not json");
    expect(hasPersistedSession()).toBe(false);
    sessionStorage.setItem("fosi-drop-session", JSON.stringify({ sessionId: "x" }));
    expect(hasPersistedSession()).toBe(false);
  });

  it("is true for a complete persisted session record", () => {
    sessionStorage.setItem(
      "fosi-drop-session",
      JSON.stringify({
        sessionId: "session-1",
        peerId: "host-1",
        peerToken: "secret",
        pairing: { token: "t", code: "ABC234", expiresAt: Date.now() + 60_000 },
      }),
    );
    expect(hasPersistedSession()).toBe(true);
  });
});
