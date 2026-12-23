import type { TransferChannel } from "../src/types.js";

type Listener = (event: any) => void;

export interface ChannelPairOptions {
  latencyMs?: number;
  /** Optional mutation of messages travelling from sender (a) to receiver (b). */
  transformToReceiver?: (data: string | ArrayBuffer) => string | ArrayBuffer;
}

/**
 * In-process pair of reliable, ordered channels used to exercise the transfer
 * engine without a browser. The engine's real WebRTC path is covered by the
 * Playwright end-to-end test.
 */
export class FakeEndpoint implements TransferChannel {
  readyState = "open";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  peakBufferedAmount = 0;
  peer: FakeEndpoint | null = null;
  latencyMs: number;
  transformOutgoing: ((data: string | ArrayBuffer) => string | ArrayBuffer) | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly onDelivered: (bytes: number) => void;

  constructor(options: { latencyMs?: number; onDelivered?: (bytes: number) => void } = {}) {
    this.latencyMs = options.latencyMs ?? 0;
    this.onDelivered = options.onDelivered ?? (() => undefined);
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string, event: any): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }

  send(data: string | ArrayBuffer): void {
    if (this.readyState !== "open") throw new Error("Channel is not open");
    const bytes = typeof data === "string" ? new TextEncoder().encode(data).byteLength : data.byteLength;
    const copy = typeof data === "string" ? data : data.slice(0);
    this.bufferedAmount += bytes;
    this.peakBufferedAmount = Math.max(this.peakBufferedAmount, this.bufferedAmount);
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.bufferedAmount = Math.max(0, this.bufferedAmount - bytes);
      this.onDelivered(bytes);
      if (this.bufferedAmount <= this.bufferedAmountLowThreshold) {
        this.emit("bufferedamountlow", {});
      }
      const peer = this.peer;
      if (this.readyState !== "open" || !peer || peer.readyState !== "open") return;
      let outgoing: string | ArrayBuffer = copy;
      if (this.transformOutgoing) outgoing = this.transformOutgoing(outgoing);
      peer.emit("message", { data: outgoing });
    }, this.latencyMs);
    this.timers.add(timer);
  }

  /** Simulates abrupt loss of the connection. */
  sever(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    const wasOpen = this.readyState === "open";
    this.readyState = "closed";
    this.bufferedAmount = 0;
    if (wasOpen) this.emit("close", {});
  }
}

export interface ChannelPair {
  a: FakeEndpoint;
  b: FakeEndpoint;
  disconnect: () => void;
  bytesDeliveredToB: () => number;
  bytesDeliveredToA: () => number;
}

export function createChannelPair(options: ChannelPairOptions = {}): ChannelPair {
  let deliveredToB = 0;
  let deliveredToA = 0;
  const a = new FakeEndpoint({
    latencyMs: options.latencyMs ?? 0,
    onDelivered: () => {
      deliveredToA += 1;
    },
  });
  const b = new FakeEndpoint({
    latencyMs: options.latencyMs ?? 0,
    onDelivered: (bytes) => {
      deliveredToB += bytes;
    },
  });
  a.peer = b;
  b.peer = a;
  if (options.transformToReceiver) {
    const transform = options.transformToReceiver;
    a.transformOutgoing = transform;
  }
  return {
    a,
    b,
    disconnect: () => {
      a.sever();
      b.sever();
    },
    bytesDeliveredToB: () => deliveredToB,
    bytesDeliveredToA: () => deliveredToA,
  };
}
