import type { SignalMessage } from "@fosi-drop/protocol";

export type LinkState = "idle" | "connecting" | "connected" | "disconnected" | "failed" | "closed";
export type ConnectionPath = "direct" | "relay" | "unknown";

export interface WebRtcLinkOptions {
  /** The session host is always the offerer and creates the DataChannel. */
  initiator: boolean;
  iceServers: RTCIceServer[];
  sendSignal: (signal: SignalMessage) => void;
  onStateChange?: (state: LinkState) => void;
  onPathChange?: (path: ConnectionPath) => void;
  onChannel?: (channel: RTCDataChannel | null) => void;
  onError?: (message: string) => void;
}

const CHANNEL_LABEL = "fosi-drop";
const MAX_BUFFERED_CANDIDATES = 128;

interface CandidatePairLike {
  id: string;
  state?: string;
  nominated?: boolean;
  selected?: boolean;
  localCandidateId?: string;
  remoteCandidateId?: string;
}

interface CandidateLike {
  candidateType?: string;
}

/**
 * Owns one RTCPeerConnection generation at a time. Every reconnect or ICE
 * restart creates a fresh generation; signaling messages are tagged with the
 * generation so stale SDP/ICE from an old connection can never be applied.
 */
export class WebRtcLink {
  private readonly initiator: boolean;
  private readonly iceServers: RTCIceServer[];
  private readonly sendSignal: (signal: SignalMessage) => void;
  private readonly onStateChange?: (state: LinkState) => void;
  private readonly onPathChange?: (path: ConnectionPath) => void;
  private readonly onChannel?: (channel: RTCDataChannel | null) => void;
  private readonly onError?: (message: string) => void;

  private generation = 0;
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private remoteDescriptionSet = false;
  private readonly pendingCandidates = new Map<number, RTCIceCandidateInit[]>();
  private pathTimer: ReturnType<typeof setInterval> | null = null;
  private state: LinkState = "idle";
  private path: ConnectionPath = "unknown";
  private offerInFlight = false;
  private offerQueued = false;
  private destroyed = false;

  constructor(options: WebRtcLinkOptions) {
    this.initiator = options.initiator;
    this.iceServers = options.iceServers;
    this.sendSignal = options.sendSignal;
    this.onStateChange = options.onStateChange;
    this.onPathChange = options.onPathChange;
    this.onChannel = options.onChannel;
    this.onError = options.onError;
  }

  get currentState(): LinkState {
    return this.state;
  }

  get currentPath(): ConnectionPath {
    return this.path;
  }

  get currentGeneration(): number {
    return this.generation;
  }

  get dataChannel(): RTCDataChannel | null {
    return this.channel;
  }

  /* ─────────────────────────── Offer / answer ─────────────────────────── */

  /** Initiator: creates a new peer connection generation and sends an offer. */
  async offer(): Promise<void> {
    if (this.destroyed || !this.initiator) return;
    if (this.offerInFlight) {
      this.offerQueued = true;
      return;
    }
    this.offerInFlight = true;
    try {
      do {
        this.offerQueued = false;
        await this.createOfferOnce();
      } while (this.offerQueued && !this.destroyed);
    } finally {
      this.offerInFlight = false;
    }
  }

  private async createOfferOnce(): Promise<void> {
    if (this.destroyed) return;
    this.closePeer();
    this.generation += 1;
    const generation = this.generation;
    this.setPath("unknown");
    this.setState("connecting");

    try {
      const pc = this.createPeer(generation, true);
      const channel = pc.createDataChannel(CHANNEL_LABEL, { ordered: true });
      this.attachChannel(channel, generation);
      const offer = await pc.createOffer();
      if (this.destroyed || generation !== this.generation || this.pc !== pc) return;
      await pc.setLocalDescription(offer);
      if (this.destroyed || generation !== this.generation || this.pc !== pc) return;
      const sdp = pc.localDescription?.sdp ?? offer.sdp;
      if (!sdp) throw new Error("The browser produced an empty offer.");
      this.sendSignal({ type: "offer", sdp, generation });
    } catch {
      if (!this.destroyed && generation === this.generation) {
        this.setState("failed");
        this.onError?.("Could not start the peer-to-peer connection. Please try reconnecting.");
      }
    }
  }

  private createPeer(generation: number, initiator: boolean): RTCPeerConnection {
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    });
    this.pc = pc;
    this.remoteDescriptionSet = false;

    pc.onicecandidate = (event) => {
      if (this.destroyed || generation !== this.generation || this.pc !== pc) return;
      const candidate = event.candidate;
      if (!candidate || !candidate.candidate) return;
      this.sendSignal({
        type: "candidate",
        generation,
        candidate: {
          candidate: candidate.candidate,
          sdpMid: candidate.sdpMid ?? null,
          sdpMLineIndex: candidate.sdpMLineIndex ?? null,
          ...(candidate.usernameFragment ? { usernameFragment: candidate.usernameFragment } : {}),
        },
      });
    };

    pc.onconnectionstatechange = () => {
      if (this.destroyed || generation !== this.generation || this.pc !== pc) return;
      this.handleConnectionState(pc.connectionState);
    };

    pc.oniceconnectionstatechange = () => {
      if (this.destroyed || generation !== this.generation || this.pc !== pc) return;
      if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
        void this.refreshPath();
      }
    };

    if (!initiator) {
      pc.ondatachannel = (event) => {
        if (this.destroyed || generation !== this.generation || this.pc !== pc) return;
        this.attachChannel(event.channel, generation);
      };
    }

    return pc;
  }

  /* ─────────────────────────── Incoming signaling ─────────────────────────── */

  async handleSignal(signal: SignalMessage): Promise<void> {
    if (this.destroyed) return;
    try {
      switch (signal.type) {
        case "offer":
          await this.handleOffer(signal.sdp, signal.generation);
          break;
        case "answer":
          await this.handleAnswer(signal.sdp, signal.generation);
          break;
        case "candidate":
          await this.handleRemoteCandidate(signal.generation, signal.candidate);
          break;
      }
    } catch {
      if (!this.destroyed) this.onError?.("Could not negotiate the peer-to-peer connection.");
    }
  }

  private async handleOffer(sdp: string, generation: number): Promise<void> {
    if (this.initiator) return;
    if (generation < this.generation) return;
    if (generation === this.generation && this.pc && this.remoteDescriptionSet) return;

    if (!this.pc || generation > this.generation) {
      this.closePeer();
      this.generation = generation;
      this.setPath("unknown");
      this.setState("connecting");
      this.createPeer(generation, false);
    }
    const pc = this.pc;
    if (!pc) return;

    await pc.setRemoteDescription({ type: "offer", sdp });
    if (this.destroyed || generation !== this.generation || this.pc !== pc) return;
    this.remoteDescriptionSet = true;
    await this.flushCandidates(generation, pc);

    const answer = await pc.createAnswer();
    if (this.destroyed || generation !== this.generation || this.pc !== pc) return;
    await pc.setLocalDescription(answer);
    if (this.destroyed || generation !== this.generation || this.pc !== pc) return;
    const localSdp = pc.localDescription?.sdp ?? answer.sdp;
    if (!localSdp) throw new Error("The browser produced an empty answer.");
    this.sendSignal({ type: "answer", sdp: localSdp, generation });
  }

  private async handleAnswer(sdp: string, generation: number): Promise<void> {
    if (!this.initiator) return;
    const pc = this.pc;
    if (!pc || generation !== this.generation || this.remoteDescriptionSet) return;
    await pc.setRemoteDescription({ type: "answer", sdp });
    if (this.destroyed || generation !== this.generation || this.pc !== pc) return;
    this.remoteDescriptionSet = true;
    await this.flushCandidates(generation, pc);
  }

  private async handleRemoteCandidate(generation: number, candidate: RTCIceCandidateInit): Promise<void> {
    if (generation < this.generation) return;
    const pc = this.pc;
    if (pc && generation === this.generation && this.remoteDescriptionSet) {
      await pc.addIceCandidate(candidate).catch(() => undefined);
      return;
    }
    const list = this.pendingCandidates.get(generation) ?? [];
    if (list.length < MAX_BUFFERED_CANDIDATES) {
      list.push(candidate);
      this.pendingCandidates.set(generation, list);
    }
  }

  private async flushCandidates(generation: number, pc: RTCPeerConnection): Promise<void> {
    const list = this.pendingCandidates.get(generation);
    this.pendingCandidates.delete(generation);
    // Candidates for older generations can never be useful.
    for (const key of [...this.pendingCandidates.keys()]) {
      if (key < generation) this.pendingCandidates.delete(key);
    }
    if (!list) return;
    for (const candidate of list) {
      if (this.destroyed || generation !== this.generation || this.pc !== pc) return;
      await pc.addIceCandidate(candidate).catch(() => undefined);
    }
  }

  /* ─────────────────────────── DataChannel ─────────────────────────── */

  private attachChannel(channel: RTCDataChannel, generation: number): void {
    channel.binaryType = "arraybuffer";
    this.channel = channel;
    channel.onopen = () => {
      if (this.destroyed || generation !== this.generation) return;
      this.setState("connected");
      this.startPathPolling();
      void this.refreshPath();
      this.onChannel?.(channel);
    };
    channel.onclose = () => {
      if (this.destroyed || generation !== this.generation) return;
      this.onChannel?.(null);
      this.syncStateFromPeer();
    };
    channel.onerror = () => {
      // Close/error details are surfaced through connection state changes.
    };
  }

  /* ─────────────────────────── Connection state ─────────────────────────── */

  private handleConnectionState(pcState: RTCPeerConnectionState): void {
    if (pcState === "connected") {
      if (this.channel?.readyState === "open") {
        this.setState("connected");
        this.startPathPolling();
        void this.refreshPath();
      } else {
        this.setState("connecting");
      }
      return;
    }
    if (pcState === "connecting") {
      this.setState("connecting");
      return;
    }
    if (pcState === "disconnected") {
      this.setState("disconnected");
      return;
    }
    if (pcState === "failed") {
      this.stopPathPolling();
      this.setState("failed");
      if (!this.destroyed) this.onError?.("The peer-to-peer connection failed. Trying to reconnect…");
      return;
    }
    this.setState("closed");
  }

  private syncStateFromPeer(): void {
    const pcState = this.pc?.connectionState;
    if (!pcState || pcState === "closed") {
      this.setState("closed");
    } else if (pcState === "connected") {
      this.setState(this.channel?.readyState === "open" ? "connected" : "connecting");
    } else {
      this.handleConnectionState(pcState);
    }
  }

  private setState(next: LinkState): void {
    if (this.state === next) return;
    this.state = next;
    this.onStateChange?.(next);
  }

  private setPath(next: ConnectionPath): void {
    if (this.path === next) return;
    this.path = next;
    this.onPathChange?.(next);
  }

  /* ─────────────────────────── Path detection (direct vs relay) ─────────────────────────── */

  private startPathPolling(): void {
    if (this.pathTimer) return;
    this.pathTimer = setInterval(() => {
      void this.refreshPath();
    }, 1500);
  }

  private stopPathPolling(): void {
    if (!this.pathTimer) return;
    clearInterval(this.pathTimer);
    this.pathTimer = null;
  }

  /**
   * Reads the selected ICE candidate pair from WebRTC statistics. "direct" is
   * only reported when both candidate types are known and neither is a relay
   * candidate, so the UI never claims a direct path it cannot confirm.
   */
  async refreshPath(): Promise<void> {
    const pc = this.pc;
    if (!pc || this.destroyed || pc.connectionState !== "connected") {
      if (pc && (pc.connectionState === "failed" || pc.connectionState === "closed")) this.setPath("unknown");
      return;
    }
    try {
      const stats = await pc.getStats();
      if (this.destroyed || this.pc !== pc) return;
      let selectedPairId: string | undefined;
      const pairs = new Map<string, CandidatePairLike>();
      const candidates = new Map<string, CandidateLike>();
      stats.forEach((report: Record<string, unknown>) => {
        const type = report.type as string | undefined;
        if (type === "transport" && typeof report.selectedCandidatePairId === "string") {
          selectedPairId = report.selectedCandidatePairId;
        } else if (type === "candidate-pair") {
          const pair = report as unknown as CandidatePairLike;
          pairs.set(pair.id, pair);
        } else if (type === "local-candidate" || type === "remote-candidate") {
          const candidate = report as unknown as CandidateLike & { id: string };
          candidates.set(candidate.id, candidate);
        }
      });

      let pair = selectedPairId ? pairs.get(selectedPairId) : undefined;
      if (!pair) {
        const all = [...pairs.values()];
        pair =
          all.find((item) => item.nominated && item.state === "succeeded") ??
          all.find((item) => item.selected && item.state === "succeeded") ??
          all.find((item) => item.state === "succeeded");
      }
      if (!pair) {
        this.setPath("unknown");
        return;
      }
      const local = pair.localCandidateId ? candidates.get(pair.localCandidateId) : undefined;
      const remote = pair.remoteCandidateId ? candidates.get(pair.remoteCandidateId) : undefined;
      const localType = local?.candidateType;
      const remoteType = remote?.candidateType;
      if (!localType || !remoteType) {
        this.setPath("unknown");
        return;
      }
      if (localType === "relay" || remoteType === "relay") {
        this.setPath("relay");
      } else {
        this.setPath("direct");
      }
    } catch {
      // Statistics can be unavailable briefly while ICE is settling.
    }
  }

  /* ─────────────────────────── Teardown ─────────────────────────── */

  private closePeer(): void {
    this.stopPathPolling();
    const channel = this.channel;
    const pc = this.pc;
    const hadChannel = channel !== null;
    this.channel = null;
    this.pc = null;
    this.remoteDescriptionSet = false;
    this.pendingCandidates.clear();
    if (channel) {
      channel.onopen = null;
      channel.onclose = null;
      channel.onerror = null;
      try {
        channel.close();
      } catch {
        // Already closed.
      }
    }
    if (pc) {
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      pc.ondatachannel = null;
      try {
        pc.close();
      } catch {
        // Already closed.
      }
    }
    // Let the owner detach its transfer engine from the retired channel.
    if (hadChannel && !this.destroyed) this.onChannel?.(null);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.generation += 1;
    const hadChannel = this.channel !== null;
    this.closePeer();
    if (hadChannel) this.onChannel?.(null);
    this.setState("closed");
    this.setPath("unknown");
  }
}
