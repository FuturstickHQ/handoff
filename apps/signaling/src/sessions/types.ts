import type {
  DeviceInfo,
  PeerRole,
  PublicPeer,
  SessionIntent,
  SessionSnapshot,
  SessionStatus,
} from "@fosi-drop/protocol";

export interface PeerRecord {
  id: string;
  tokenHash: string;
  socketId: string | null;
  displayName: string;
  device: DeviceInfo;
  role: PeerRole;
  isHost: boolean;
  confirmed: boolean;
  joinedAt: number;
  connected: boolean;
}

export interface SessionRecord {
  id: string;
  intent: SessionIntent;
  status: SessionStatus;
  createdAt: number;
  /** Pairing credential expiry (epoch ms). */
  expiresAt: number;
  pairedAt: number | null;
  hostPeerId: string;
  pairingTokenHash: string;
  pairingCodeHash: string;
  pairingCodeSalt: string;
  peers: PeerRecord[];
}

/**
 * Session state boundary. The bundled implementation is in-memory, which is
 * appropriate for a single signaling instance. Horizontal scaling requires a
 * Redis-backed SessionStore plus the Socket.IO Redis adapter (see docs).
 */
export interface SessionStore {
  get(id: string): Promise<SessionRecord | undefined> | SessionRecord | undefined;
  set(session: SessionRecord): Promise<void> | void;
  delete(id: string): Promise<void> | void;
  list(): Promise<SessionRecord[]> | SessionRecord[];
  size(): Promise<number> | number;
  clear?(): Promise<void> | void;
}

export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();

  get(id: string): SessionRecord | undefined {
    const session = this.sessions.get(id);
    return session ? structuredClone(session) : undefined;
  }

  set(session: SessionRecord): void {
    this.sessions.set(session.id, structuredClone(session));
  }

  delete(id: string): void {
    this.sessions.delete(id);
  }

  list(): SessionRecord[] {
    return [...this.sessions.values()].map((session) => structuredClone(session));
  }

  size(): number {
    return this.sessions.size;
  }

  clear(): void {
    this.sessions.clear();
  }
}

export function toPublicPeer(peer: PeerRecord): PublicPeer {
  return {
    id: peer.id,
    displayName: peer.displayName,
    device: peer.device,
    role: peer.role,
    connected: peer.connected,
    confirmed: peer.confirmed,
    isHost: peer.isHost,
  };
}

export function toSnapshot(session: SessionRecord, selfPeerId: string): SessionSnapshot {
  return {
    id: session.id,
    intent: session.intent,
    status: session.status,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    pairedAt: session.pairedAt,
    hostPeerId: session.hostPeerId,
    selfPeerId,
    peers: [...session.peers]
      .sort((a, b) => Number(b.isHost) - Number(a.isHost) || a.joinedAt - b.joinedAt)
      .map(toPublicPeer),
  };
}
