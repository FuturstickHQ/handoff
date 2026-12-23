import {
  LIMITS,
  chunkCountForSize,
  decodeChunkFrame,
  expectedChunkLength,
  indexesToRanges,
  parseTransferControl,
  type ChunkRange,
  type ManifestFile,
  type ReceiverControlMessage,
  type TransferManifest,
} from "@fosi-drop/protocol";
import { ChangeSignal, Emitter } from "./emitter.js";
import { IncrementalSha256 } from "./hashing.js";
import { MemoryTransferStore } from "./memory-store.js";
import {
  bytesForChunkIndexes,
  manifestFileToProgress,
  type FileProgress,
  type ReceiverEvents,
  type StoredTransfer,
  type TransferChannel,
  type TransferErrorEvent,
  type TransferSnapshot,
  type TransferStatus,
  type TransferStore,
} from "./types.js";

interface FileRuntime {
  received: Set<number>;
  chunkCount: number;
  status: "receiving" | "verifying" | "verified" | "failed";
  bytesReceived: number;
  error?: string;
  /** Incremented on reset so stale in-flight writes cannot mutate fresh state. */
  generation: number;
}

type ReceiverPhase = "idle" | "incoming" | "active" | "completed" | "failed" | "canceled" | "rejected";

export interface FileReceiverOptions {
  channel?: TransferChannel | null;
  store?: TransferStore;
}

export interface WritableLike {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
}

/**
 * Receives one file transfer at a time. Requires explicit acceptance before
 * any chunk is stored. Chunks are persisted through TransferStore, verified
 * incrementally with SHA-256, and acknowledged only after they are stored.
 */
export class FileReceiver {
  private readonly emitter = new Emitter<ReceiverEvents>();
  private readonly signal = new ChangeSignal();
  private readonly store: TransferStore;
  private readonly verifying = new Set<string>();
  private readonly pendingResets = new Map<string, Promise<void>>();

  private channel: TransferChannel | null = null;
  private channelOpen = false;
  private connectionEpoch = 0;
  private boundChannel: TransferChannel | null = null;
  private channelListeners: {
    onOpen: () => void;
    onClose: () => void;
    onMessage: (event: MessageEvent) => void;
  } | null = null;

  private manifest: TransferManifest | null = null;
  private transferId: string | null = null;
  private createdAt: number | null = null;
  private record: StoredTransfer | null = null;
  private runtime = new Map<string, FileRuntime>();
  private fileProgress: FileProgress[] = [];
  private phase: ReceiverPhase = "idle";
  private paused = false;
  private error: string | undefined;
  private completing = false;

  private pendingAcks = new Map<string, number[]>();
  private pendingAckCount = 0;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;

  private disposed = false;

  constructor(options: FileReceiverOptions = {}) {
    this.store = options.store ?? new MemoryTransferStore();
    if (options.channel) this.attachChannel(options.channel);
  }

  on<K extends keyof ReceiverEvents>(event: K, handler: (payload: ReceiverEvents[K]) => void): () => void {
    return this.emitter.on(event, handler);
  }

  /* ─────────────────────────── Channel lifecycle ─────────────────────────── */

  attachChannel(channel: TransferChannel | null): void {
    if (this.disposed) return;
    this.detachChannel();
    this.channel = channel;
    this.channelOpen = false;
    this.connectionEpoch += 1;
    this.clearAcks();

    if (channel) {
      channel.bufferedAmountLowThreshold = LIMITS.BUFFER_LOW_THRESHOLD;
      const onOpen = () => this.handleOpen();
      const onClose = () => this.handleClose();
      const onMessage = (event: MessageEvent) => this.handleMessage(event);
      this.channelListeners = { onOpen, onClose, onMessage };
      channel.addEventListener("open", onOpen);
      channel.addEventListener("close", onClose);
      channel.addEventListener("error", onClose);
      channel.addEventListener("message", onMessage);
      this.boundChannel = channel;
      if (channel.readyState === "open") this.handleOpen();
    }
    this.emitSnapshot();
    this.signal.notify();
  }

  private detachChannel(): void {
    const channel = this.boundChannel;
    const listeners = this.channelListeners;
    if (channel && listeners) {
      channel.removeEventListener("open", listeners.onOpen);
      channel.removeEventListener("close", listeners.onClose);
      channel.removeEventListener("error", listeners.onClose);
      channel.removeEventListener("message", listeners.onMessage);
    }
    this.boundChannel = null;
    this.channelListeners = null;
  }

  private handleOpen(): void {
    if (this.disposed || this.channelOpen) return;
    this.channelOpen = true;
    this.emitSnapshot();
    this.signal.notify();
  }

  private handleClose(): void {
    if (!this.channelOpen) return;
    this.channelOpen = false;
    this.clearAcks();
    this.emitSnapshot();
    this.signal.notify();
  }

  /* ─────────────────────────── Incoming data ─────────────────────────── */

  private handleMessage(event: MessageEvent): void {
    if (typeof event.data === "string") {
      this.handleControl(event.data);
      return;
    }
    if (event.data instanceof ArrayBuffer) {
      void this.handleChunk(event.data);
      return;
    }
    if (typeof Blob !== "undefined" && event.data instanceof Blob) {
      const epoch = this.connectionEpoch;
      void event.data.arrayBuffer().then((buffer) => {
        if (epoch === this.connectionEpoch) return this.handleChunk(buffer);
      });
    }
  }

  private handleControl(text: string): void {
    const message = parseTransferControl(text);
    if (!message) return;

    if (message.type === "manifest") {
      void this.handleManifest(message);
      return;
    }
    if (message.type === "session-reset") {
      void this.handleSessionReset();
      return;
    }
    if (!this.transferId || message.transferId !== this.transferId) return;

    switch (message.type) {
      case "file-reset":
        this.handleFileReset(message.fileId);
        break;
      case "transfer-pause":
        this.applyRemotePause();
        break;
      case "transfer-resume":
        this.applyRemoteResume();
        break;
      case "transfer-cancel":
        void this.handleRemoteCancel(message.reason);
        break;
      default:
        break;
    }
  }

  private validateManifest(manifest: TransferManifest): boolean {
    if (manifest.totalBytes > LIMITS.MAX_TOTAL_BYTES) return false;
    const ids = new Set<string>();
    let total = 0;
    for (const file of manifest.files) {
      if (ids.has(file.fileId)) return false;
      ids.add(file.fileId);
      const chunkCount = chunkCountForSize(file.size, manifest.chunkSize);
      if (chunkCount > 100_000_000) return false;
      total += file.size;
    }
    return total === manifest.totalBytes;
  }

  private async handleManifest(manifest: TransferManifest): Promise<void> {
    if (this.disposed) return;
    if (!this.validateManifest(manifest)) {
      this.sendControl({ type: "manifest-reject", transferId: manifest.transferId, reason: "invalid-manifest" });
      this.emitError({
        code: "protocol",
        message: "Received an invalid transfer manifest.",
        recoverable: true,
      });
      return;
    }

    // Already showing the same pending offer: keep waiting for the user.
    if (this.phase === "incoming" && this.transferId === manifest.transferId) {
      this.emitSnapshot();
      return;
    }
    if (this.phase === "incoming") {
      this.sendControl({ type: "manifest-reject", transferId: manifest.transferId, reason: "busy" });
      return;
    }

    // Re-offer of the current transfer after a DataChannel reconnect or refresh.
    if (this.transferId === manifest.transferId && this.phase !== "idle" && this.phase !== "rejected") {
      await this.handleReoffer(manifest);
      return;
    }

    // Busy with another transfer.
    if (
      this.phase === "active" ||
      (this.phase === "completed" && this.transferId !== manifest.transferId && !this.channelOpen)
    ) {
      this.sendControl({ type: "manifest-reject", transferId: manifest.transferId, reason: "busy" });
      return;
    }

    // A fresh engine (for example after a page refresh) can recover a transfer
    // the user already accepted. Explicit acceptance is still required for
    // every transfer that is not present in persistent storage.
    let existing: StoredTransfer | undefined;
    try {
      existing = await this.store.getTransfer(manifest.transferId);
    } catch {
      existing = undefined;
    }
    if (this.disposed) return;
    if (existing) {
      this.manifest = manifest;
      this.transferId = manifest.transferId;
      this.createdAt = existing.createdAt ?? Date.now();
      this.record = existing;
      this.phase = "active";
      await this.handleReoffer(manifest);
      return;
    }

    // A new incoming transfer (first offer, or after a previous transfer ended).
    this.resetState();
    this.manifest = manifest;
    this.transferId = manifest.transferId;
    this.createdAt = Date.now();
    this.phase = "incoming";
    this.paused = false;
    this.error = undefined;
    this.fileProgress = manifest.files.map((file) => manifestFileToProgress(file, "pending-accept", 0));
    this.runtime = new Map(
      manifest.files.map((file) => [
        file.fileId,
        {
          received: new Set<number>(),
          chunkCount: chunkCountForSize(file.size, manifest.chunkSize),
          status: "receiving" as const,
          bytesReceived: 0,
          generation: 0,
        },
      ]),
    );
    this.emitSnapshot();
    this.signal.notify();
  }

  /** Rebuilds state from the store when the sender re-offers an accepted transfer. */
  private async handleReoffer(manifest: TransferManifest): Promise<void> {
    const transferId = manifest.transferId;
    let record: StoredTransfer | undefined;
    try {
      record = await this.store.getTransfer(transferId);
    } catch {
      record = undefined;
    }
    if (this.disposed || this.transferId !== transferId) return;

    if (!record) {
      // Partial state is gone (for example storage was cleared). Ask again explicitly.
      this.resetState();
      this.manifest = manifest;
      this.transferId = transferId;
      this.createdAt = Date.now();
      this.phase = "incoming";
      this.fileProgress = manifest.files.map((file) => manifestFileToProgress(file, "pending-accept", 0));
      this.runtime = new Map(
        manifest.files.map((file) => [
          file.fileId,
          {
            received: new Set<number>(),
            chunkCount: chunkCountForSize(file.size, manifest.chunkSize),
            status: "receiving" as const,
            bytesReceived: 0,
            generation: 0,
          },
        ]),
      );
      this.emitSnapshot();
      return;
    }

    this.manifest = manifest;
    this.record = record;
    this.fileProgress = [];
    this.runtime = new Map();
    const rangesByFile: Array<{ fileId: string; ranges: ChunkRange[] }> = [];

    for (const file of manifest.files) {
      const chunkCount = chunkCountForSize(file.size, manifest.chunkSize);
      let indexes: number[];
      try {
        indexes = await this.store.getChunkIndexes(transferId, file.fileId);
      } catch {
        indexes = [];
      }
      const validIndexes = indexes.filter((index) => Number.isInteger(index) && index >= 0 && index < chunkCount).sort((a, b) => a - b);
      const storedState = record.files[file.fileId];
      let status: FileRuntime["status"] = "receiving";
      let error: string | undefined;
      if (storedState?.status === "verified" && validIndexes.length === chunkCount) {
        status = "verified";
      } else if (storedState?.status === "failed") {
        status = "failed";
        error = storedState.error;
      }
      const bytesReceived = status === "verified" ? file.size : bytesForChunkIndexes(validIndexes, file.size, manifest.chunkSize, chunkCount);
      this.runtime.set(file.fileId, {
        received: new Set(validIndexes),
        chunkCount,
        status,
        bytesReceived,
        ...(error ? { error } : {}),
        generation: 0,
      });
      this.fileProgress.push(
        manifestFileToProgress(
          file,
          status === "verified" ? "verified" : status === "failed" ? "failed" : "receiving",
          bytesReceived,
          error,
        ),
      );
      rangesByFile.push({ fileId: file.fileId, ranges: indexesToRanges(validIndexes) });
    }

    if (this.disposed || this.transferId !== transferId) return;

    const failed = manifest.files.find((file) => this.runtime.get(file.fileId)?.status === "failed");
    const allVerified = manifest.files.every((file) => this.runtime.get(file.fileId)?.status === "verified");
    this.phase = failed ? "failed" : allVerified ? "completed" : "active";
    this.error = failed ? this.runtime.get(failed.fileId)?.error : undefined;

    // Sender waits for manifest-accept after attaching a new channel.
    this.sendControl({
      type: "manifest-accept",
      transferId,
      received: rangesByFile,
    });

    // Re-send terminal file outcomes the sender may have missed.
    for (const file of manifest.files) {
      const rt = this.runtime.get(file.fileId);
      if (rt?.status === "verified") {
        this.sendControl({ type: "file-verified", transferId, fileId: file.fileId });
      } else if (rt?.status === "failed") {
        this.sendControl({
          type: "file-failed",
          transferId,
          fileId: file.fileId,
          reason: "integrity",
          message: rt.error,
        });
      }
    }

    if (allVerified) {
      this.record = { ...record, status: "completed" };
      this.sendControl({ type: "transfer-complete", transferId, failedFileIds: [] });
      this.emitSnapshot();
      this.emitter.emit("completed", this.getSnapshot());
      return;
    }

    this.emitSnapshot();
    if (this.phase === "active") {
      // Files fully stored but not yet verified are verified in order.
      this.maybeVerifyNext();
    }
  }

  /**
   * A sender without transfer state (for example after a page reload) asked
   * the receiver to discard any interrupted transfer. Completed transfers are
   * never discarded here because the user may not have saved them yet.
   */
  private async handleSessionReset(): Promise<void> {
    if (this.disposed) return;
    // Completed transfers are never discarded here: the user may not have saved them yet.
    if (this.phase === "completed") return;
    let cleared = false;

    if (this.phase === "incoming" || this.phase === "active" || this.phase === "failed") {
      const transferId = this.transferId;
      this.clearAcks();
      this.pendingResets.clear();
      this.verifying.clear();
      for (const runtime of this.runtime.values()) runtime.generation += 1;
      this.resetState();
      if (transferId) {
        try {
          await this.store.deleteTransfer(transferId);
        } catch {
          // Partial data is pruned later if deletion fails.
        }
        cleared = true;
      }
    }

    // Also remove leftover partial transfers from an earlier sender page
    // (for example a fresh engine that has not loaded any transfer yet).
    try {
      const transfers = await this.store.listTransfers();
      for (const transfer of transfers) {
        if (transfer.status === "accepted") {
          await this.store.deleteTransfer(transfer.transferId);
          cleared = true;
        }
      }
    } catch {
      // Storage may be unavailable; nothing else to clear.
    }

    if (this.disposed || !cleared) return;
    this.error = "The sender's page was reloaded, so the interrupted transfer was cleared. Waiting for the sender to choose files again.";
    this.emitSnapshot();
    this.signal.notify();
  }

  async acceptIncoming(): Promise<void> {
    if (this.disposed || this.phase !== "incoming" || !this.manifest || !this.transferId) return;
    const manifest = this.manifest;
    const record: StoredTransfer = {
      transferId: manifest.transferId,
      manifest,
      status: "accepted",
      files: Object.fromEntries(manifest.files.map((file) => [file.fileId, { status: "receiving" as const }])),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    try {
      await this.store.putTransfer(record);
    } catch {
      this.sendControl({
        type: "manifest-reject",
        transferId: manifest.transferId,
        reason: "Receiver storage is unavailable.",
      });
      this.phase = "rejected";
      this.error = "Not enough local storage to start receiving.";
      this.emitError({ code: "storage", message: this.error, recoverable: true });
      this.emitSnapshot();
      return;
    }
    if (this.disposed || this.phase !== "incoming" || this.transferId !== manifest.transferId) return;

    this.record = record;
    this.phase = "active";
    this.paused = false;
    this.error = undefined;
    this.fileProgress = manifest.files.map((file) => manifestFileToProgress(file, "receiving", 0));
    this.runtime = new Map(
      manifest.files.map((file) => [
        file.fileId,
        {
          received: new Set<number>(),
          chunkCount: chunkCountForSize(file.size, manifest.chunkSize),
          status: "receiving" as const,
          bytesReceived: 0,
          generation: 0,
        },
      ]),
    );
    this.sendControl({ type: "manifest-accept", transferId: manifest.transferId, received: [] });
    this.emitSnapshot();
    this.signal.notify();
    this.maybeVerifyNext();
  }

  rejectIncoming(): void {
    if (this.phase !== "incoming" || !this.transferId) return;
    this.sendControl({
      type: "manifest-reject",
      transferId: this.transferId,
      reason: "The receiver declined this transfer.",
    });
    this.phase = "rejected";
    for (const file of this.fileProgress) file.status = "canceled";
    this.emitSnapshot();
    this.signal.notify();
  }

  private handleChunk(buffer: ArrayBuffer): void {
    const frame = decodeChunkFrame(buffer);
    if (!frame) {
      this.emitError({ code: "protocol", message: "Ignored a malformed data frame.", recoverable: true });
      return;
    }
    if (!this.manifest || !this.transferId || frame.header.t !== this.transferId) return;
    if (this.phase !== "active") return;
    const fileInfo = this.manifest.files.find((file) => file.fileId === frame.header.f);
    if (!fileInfo) return;
    const runtime = this.runtime.get(fileInfo.fileId);
    const progress = this.fileProgress.find((file) => file.fileId === fileInfo.fileId);
    if (!runtime || !progress) return;

    const chunkCount = runtime.chunkCount;
    const index = frame.header.i;
    if (index < 0 || index >= chunkCount) {
      void this.failFile(fileInfo.fileId, "invalid", "Chunk index is out of range.");
      return;
    }
    const expected = expectedChunkLength(fileInfo.size, this.manifest.chunkSize, index, chunkCount);
    if (frame.payload.byteLength !== expected) {
      void this.failFile(fileInfo.fileId, "invalid", "Chunk size did not match the manifest.");
      return;
    }

    // Duplicate chunks (for example after a resume) are idempotent.
    if (runtime.status === "verified" || runtime.status === "verifying" || runtime.received.has(index)) {
      this.queueAck(fileInfo.fileId, index);
      return;
    }

    const payloadCopy = frame.payload.slice().buffer;
    const generation = runtime.generation;
    const epoch = this.connectionEpoch;
    const transferId = this.transferId;

    void (async () => {
      const pendingReset = this.pendingResets.get(fileInfo.fileId);
      if (pendingReset) await pendingReset;
      if (
        this.disposed ||
        epoch !== this.connectionEpoch ||
        this.phase !== "active" ||
        this.transferId !== transferId ||
        runtime.generation !== generation
      ) {
        return;
      }
      try {
        await this.store.saveChunk(transferId, fileInfo.fileId, index, new Blob([payloadCopy]));
      } catch (error) {
        if (runtime.generation !== generation) return;
        const quota = isQuotaError(error);
        await this.failFile(
          fileInfo.fileId,
          quota ? "storage" : "unknown",
          quota
            ? "Not enough storage on this device to save the file."
            : "Could not save received data to local storage.",
        );
        return;
      }
      if (
        this.disposed ||
        this.phase !== "active" ||
        this.transferId !== transferId ||
        runtime.generation !== generation ||
        runtime.received.has(index)
      ) {
        return;
      }
      runtime.received.add(index);
      runtime.bytesReceived = Math.min(fileInfo.size, runtime.bytesReceived + expected);
      progress.bytesTransferred = runtime.bytesReceived;
      this.queueAck(fileInfo.fileId, index);

      if (runtime.received.size === runtime.chunkCount) {
        this.flushAcks();
        this.maybeVerifyNext();
      }
    })();
  }

  /* ─────────────────────────── ACK batching ─────────────────────────── */

  private queueAck(fileId: string, index: number): void {
    let list = this.pendingAcks.get(fileId);
    if (!list) {
      list = [];
      this.pendingAcks.set(fileId, list);
    }
    if (!list.includes(index)) {
      list.push(index);
      this.pendingAckCount += 1;
    }
    if (this.pendingAckCount >= LIMITS.ACK_BATCH_SIZE) {
      this.flushAcks();
      return;
    }
    if (!this.ackTimer) {
      this.ackTimer = setTimeout(() => {
        this.ackTimer = null;
        this.flushAcks();
      }, LIMITS.ACK_BATCH_INTERVAL_MS);
    }
  }

  private flushAcks(): void {
    if (this.ackTimer) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
    if (this.pendingAcks.size === 0) return;
    const batches = [...this.pendingAcks.entries()];
    this.pendingAcks.clear();
    this.pendingAckCount = 0;
    if (!this.transferId || !this.channelOpen) return;
    for (const [fileId, indexes] of batches) {
      for (let offset = 0; offset < indexes.length; offset += 256) {
        const chunk = indexes.slice(offset, offset + 256);
        if (chunk.length === 0) continue;
        this.sendControl({
          type: "chunk-ack",
          transferId: this.transferId,
          fileId,
          indexes: chunk,
        });
      }
    }
    this.emitSnapshot();
  }

  private clearAcks(): void {
    if (this.ackTimer) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
    this.pendingAcks.clear();
    this.pendingAckCount = 0;
  }

  /* ─────────────────────────── Verification ─────────────────────────── */

  /** Starts verification for the first unverified file if all its chunks are stored. */
  private maybeVerifyNext(): void {
    if (this.disposed || this.phase !== "active" || !this.manifest) return;
    const index = this.fileProgress.findIndex((file) => file.status !== "verified");
    if (index === -1) {
      void this.completeTransfer();
      return;
    }
    const fileInfo = this.manifest.files[index];
    const progress = this.fileProgress[index];
    const runtime = fileInfo ? this.runtime.get(fileInfo.fileId) : undefined;
    if (!fileInfo || !progress || !runtime) return;
    if (runtime.status !== "receiving") return;
    if (runtime.received.size !== runtime.chunkCount) return;
    void this.verifyFile(fileInfo.fileId);
  }

  private async verifyFile(fileId: string): Promise<void> {
    if (this.disposed || !this.manifest || !this.transferId || this.phase !== "active") return;
    const fileInfo = this.manifest.files.find((file) => file.fileId === fileId);
    const runtime = this.runtime.get(fileId);
    const progress = this.fileProgress.find((file) => file.fileId === fileId);
    if (!fileInfo || !runtime || !progress || runtime.status !== "receiving") return;
    if (this.verifying.has(fileId)) return;
    this.verifying.add(fileId);
    const transferId = this.transferId;
    const generation = runtime.generation;
    const chunkCount = runtime.chunkCount;
    runtime.status = "verifying";
    progress.status = "verifying";
    this.emitSnapshot();

    try {
      this.flushAcks();
      const hasher = new IncrementalSha256();
      for (let index = 0; index < chunkCount; index += 1) {
        const chunk = await this.store.getChunk(transferId, fileId, index);
        if (!chunk) {
          if (runtime.generation === generation && this.transferId === transferId && this.phase === "active") {
            await this.failFile(fileId, "integrity", "A chunk was missing during integrity verification.");
          }
          return;
        }
        hasher.update(new Uint8Array(await chunk.arrayBuffer()));
        if (
          this.disposed ||
          this.transferId !== transferId ||
          runtime.generation !== generation ||
          this.phase !== "active"
        ) {
          return;
        }
      }
      const digest = hasher.digestHex();
      if (
        this.disposed ||
        this.transferId !== transferId ||
        runtime.generation !== generation ||
        this.phase !== "active"
      ) {
        return;
      }
      if (digest !== fileInfo.sha256) {
        await this.failFile(
          fileId,
          "integrity",
          "Integrity check failed. The received file does not match the sender's SHA-256 hash.",
        );
        return;
      }

      runtime.status = "verified";
      runtime.bytesReceived = fileInfo.size;
      runtime.error = undefined;
      progress.status = "verified";
      progress.bytesTransferred = fileInfo.size;
      progress.error = undefined;
      if (this.record) {
        this.record.files[fileId] = { status: "verified" };
        this.record.updatedAt = Date.now();
        try {
          await this.store.putTransfer(this.record);
        } catch {
          // Verification still succeeded; metadata will be rebuilt from chunks on resume.
        }
      }
      if (this.disposed || this.transferId !== transferId || this.phase !== "active") return;
      this.sendControl({ type: "file-verified", transferId, fileId });
      this.emitSnapshot();
      this.signal.notify();
      this.verifying.delete(fileId);
      this.maybeVerifyNext();
    } catch {
      if (!this.disposed && this.transferId === transferId && runtime.generation === generation) {
        await this.failFile(fileId, "unknown", "Integrity verification could not be completed.");
      }
    } finally {
      this.verifying.delete(fileId);
    }
  }

  private async completeTransfer(): Promise<void> {
    if (this.completing || this.phase !== "active" || !this.manifest || !this.transferId) return;
    if (!this.fileProgress.every((file) => file.status === "verified")) return;
    this.completing = true;
    try {
      const transferId = this.transferId;
      if (this.record) {
        this.record.status = "completed";
        this.record.updatedAt = Date.now();
        try {
          await this.store.putTransfer(this.record);
        } catch {
          // The chunks are still in the store; completion can be re-derived.
        }
      }
      if (this.disposed || this.transferId !== transferId || this.phase !== "active") return;
      this.phase = "completed";
      this.paused = false;
      this.error = undefined;
      this.sendControl({ type: "transfer-complete", transferId, failedFileIds: [] });
      const snapshot = this.emitSnapshot();
      this.emitter.emit("completed", snapshot);
      this.signal.notify();
    } finally {
      this.completing = false;
    }
  }

  private async failFile(
    fileId: string,
    reason: "integrity" | "storage" | "invalid" | "unknown",
    message: string,
  ): Promise<void> {
    if (!this.manifest || !this.transferId) return;
    const runtime = this.runtime.get(fileId);
    const progress = this.fileProgress.find((file) => file.fileId === fileId);
    if (!runtime || !progress) return;
    runtime.status = "failed";
    runtime.error = message;
    runtime.generation += 1;
    progress.status = "failed";
    progress.error = message;
    this.pendingAcks.delete(fileId);
    this.pendingAckCount = 0;
    this.phase = "failed";
    this.paused = false;
    this.error = message;
    if (this.record) {
      this.record.files[fileId] = { status: "failed", error: message };
      this.record.updatedAt = Date.now();
      try {
        await this.store.putTransfer(this.record);
      } catch {
        // Best effort; in-memory state still reflects the failure.
      }
    }
    this.sendControl({
      type: "file-failed",
      transferId: this.transferId,
      fileId,
      reason,
      message,
    });
    const code: TransferErrorEvent["code"] =
      reason === "storage" ? "storage" : reason === "integrity" ? "integrity" : reason === "invalid" ? "protocol" : "unknown";
    this.emitError({ code, message, fileId, recoverable: true });
    this.emitSnapshot();
    this.signal.notify();
  }

  /* ─────────────────────────── Retry / controls ─────────────────────────── */

  private handleFileReset(fileId: string): void {
    if (!this.manifest || !this.transferId) return;
    const fileInfo = this.manifest.files.find((file) => file.fileId === fileId);
    const runtime = this.runtime.get(fileId);
    const progress = this.fileProgress.find((file) => file.fileId === fileId);
    if (!fileInfo || !runtime || !progress) return;
    if (this.phase !== "active" && this.phase !== "failed") return;
    const transferId = this.transferId;

    // Reset in-memory state synchronously so the sender's resent chunks are accepted.
    runtime.generation += 1;
    runtime.received.clear();
    runtime.bytesReceived = 0;
    runtime.status = "receiving";
    runtime.error = undefined;
    progress.status = "receiving";
    progress.bytesTransferred = 0;
    progress.error = undefined;
    this.verifying.delete(fileId);
    this.phase = "active";
    this.error = undefined;
    this.clearAcks();
    if (this.record) {
      this.record.status = "accepted";
      this.record.files[fileId] = { status: "receiving" };
      this.record.updatedAt = Date.now();
    }

    const resetPromise = (async () => {
      try {
        await this.store.deleteFileChunks(transferId, fileId);
        if (this.record) await this.store.putTransfer(this.record);
      } catch {
        // If cleanup fails, chunk indexes from the store are not re-read; overwrite semantics still apply.
      } finally {
        this.pendingResets.delete(fileId);
      }
      if (!this.disposed && this.transferId === transferId && this.phase === "active") {
        this.maybeVerifyNext();
      }
    })();
    this.pendingResets.set(fileId, resetPromise);
    this.emitSnapshot();
    this.signal.notify();
  }

  /** Receiver-initiated retry of a failed file. */
  async retryFile(fileId: string): Promise<void> {
    if (!this.manifest || !this.transferId || this.phase !== "failed") return;
    const fileInfo = this.manifest.files.find((file) => file.fileId === fileId);
    const runtime = this.runtime.get(fileId);
    const progress = this.fileProgress.find((file) => file.fileId === fileId);
    if (!fileInfo || !runtime || !progress) return;
    const transferId = this.transferId;

    runtime.generation += 1;
    runtime.received.clear();
    runtime.bytesReceived = 0;
    runtime.status = "receiving";
    runtime.error = undefined;
    progress.status = "receiving";
    progress.bytesTransferred = 0;
    progress.error = undefined;
    this.verifying.delete(fileId);
    this.phase = "active";
    this.error = undefined;
    this.clearAcks();
    if (this.record) {
      this.record.status = "accepted";
      this.record.files[fileId] = { status: "receiving" };
      this.record.updatedAt = Date.now();
    }

    try {
      await this.store.deleteFileChunks(transferId, fileId);
      if (this.record) await this.store.putTransfer(this.record);
    } catch {
      // Best effort; resends overwrite chunk keys.
    }
    if (this.disposed || this.transferId !== transferId || this.phase !== "active") return;
    this.sendControl({ type: "retry-file", transferId, fileId });
    this.emitSnapshot();
    this.signal.notify();
    this.maybeVerifyNext();
  }

  pause(): void {
    if (this.phase !== "active" || this.paused) return;
    this.paused = true;
    if (this.transferId) this.sendControl({ type: "transfer-pause", transferId: this.transferId });
    this.emitSnapshot();
    this.signal.notify();
  }

  resume(): void {
    if (this.phase !== "active" || !this.paused) return;
    this.paused = false;
    if (this.transferId) this.sendControl({ type: "transfer-resume", transferId: this.transferId });
    this.emitSnapshot();
    this.signal.notify();
  }

  private applyRemotePause(): void {
    if (this.phase !== "active" || this.paused) return;
    this.paused = true;
    this.emitSnapshot();
  }

  private applyRemoteResume(): void {
    if (this.phase !== "active" || !this.paused) return;
    this.paused = false;
    this.emitSnapshot();
  }

  /** Receiver-initiated cancel. Discards partial data. Completed files are cleared with clearCompleted(). */
  async cancel(): Promise<void> {
    if (this.phase === "incoming") {
      this.rejectIncoming();
      return;
    }
    if (this.phase !== "active" && this.phase !== "failed") return;
    const transferId = this.transferId;
    this.phase = "canceled";
    this.paused = false;
    this.error = "Transfer canceled.";
    this.clearAcks();
    this.verifying.clear();
    for (const runtime of this.runtime.values()) runtime.generation += 1;
    for (const progress of this.fileProgress) progress.status = "canceled";
    if (transferId) {
      this.sendControl({ type: "transfer-cancel", transferId, reason: "user" });
      try {
        await this.store.deleteTransfer(transferId);
      } catch {
        this.emitError({ code: "storage", message: "Could not remove partial transfer data.", recoverable: false });
      }
    }
    this.emitSnapshot();
    this.signal.notify();
  }

  private async handleRemoteCancel(reason?: string): Promise<void> {
    if (this.phase === "idle" || this.phase === "canceled" || this.phase === "rejected") return;
    if (this.phase === "completed") return;
    const transferId = this.transferId;
    const wasIncoming = this.phase === "incoming";
    this.phase = "canceled";
    this.paused = false;
    this.error =
      reason === "session-ended"
        ? "The session ended before the transfer finished."
        : "The sender canceled the transfer.";
    this.clearAcks();
    this.verifying.clear();
    for (const runtime of this.runtime.values()) runtime.generation += 1;
    for (const progress of this.fileProgress) progress.status = "canceled";
    if (!wasIncoming && transferId) {
      try {
        await this.store.deleteTransfer(transferId);
      } catch {
        // Ignore cleanup failure; data will be pruned later.
      }
    }
    this.emitSnapshot();
    this.signal.notify();
  }

  /* ─────────────────────────── Reading received files ─────────────────────────── */

  private requireVerifiedFile(fileId: string): { file: ManifestFile; runtime: FileRuntime } {
    if (!this.manifest) throw new Error("No transfer is loaded");
    const file = this.manifest.files.find((item) => item.fileId === fileId);
    const runtime = this.runtime.get(fileId);
    if (!file || !runtime || runtime.status !== "verified") {
      throw new Error("File is not verified");
    }
    return { file, runtime };
  }

  /** Builds a Blob from persisted chunks without loading the entire file into a JS buffer. */
  async getFileBlob(fileId: string): Promise<Blob> {
    const { file, runtime } = this.requireVerifiedFile(fileId);
    if (!this.transferId) throw new Error("No transfer is loaded");
    const groups: Blob[] = [];
    let group: Blob[] = [];
    for (let index = 0; index < runtime.chunkCount; index += 1) {
      const chunk = await this.store.getChunk(this.transferId, fileId, index);
      if (!chunk) throw new Error("A received chunk is missing from local storage");
      group.push(chunk);
      if (group.length >= 64) {
        groups.push(new Blob(group));
        group = [];
      }
    }
    if (group.length > 0) groups.push(new Blob(group));
    return new Blob(groups, { type: file.mime || "application/octet-stream" });
  }

  /** Streams verified chunks sequentially into a File System Access API writable. */
  async saveFileToWritable(fileId: string, writable: WritableLike): Promise<void> {
    const { runtime } = this.requireVerifiedFile(fileId);
    if (!this.transferId) throw new Error("No transfer is loaded");
    for (let index = 0; index < runtime.chunkCount; index += 1) {
      const chunk = await this.store.getChunk(this.transferId, fileId, index);
      if (!chunk) throw new Error("A received chunk is missing from local storage");
      await writable.write(chunk);
    }
    await writable.close();
  }

  /** Removes completed transfer data from local storage. */
  async clearCompleted(): Promise<void> {
    if (this.phase !== "completed" || !this.transferId) return;
    const transferId = this.transferId;
    await this.store.deleteTransfer(transferId);
    if (this.transferId !== transferId) return;
    this.resetState();
    this.emitSnapshot();
    this.signal.notify();
  }

  /* ─────────────────────────── State helpers ─────────────────────────── */

  private resetState(): void {
    this.clearAcks();
    this.pendingResets.clear();
    this.verifying.clear();
    this.manifest = null;
    this.transferId = null;
    this.createdAt = null;
    this.record = null;
    this.runtime = new Map();
    this.fileProgress = [];
    this.phase = "idle";
    this.paused = false;
    this.error = undefined;
    this.completing = false;
  }

  private computeStatus(): TransferStatus {
    switch (this.phase) {
      case "idle":
        return "idle";
      case "incoming":
        return this.channelOpen ? "incoming" : "reconnecting";
      case "active":
        if (!this.channelOpen) return "reconnecting";
        if (this.paused) return "paused";
        if (this.fileProgress.some((file) => file.status === "verifying")) return "verifying";
        return "transferring";
      case "completed":
        return "completed";
      case "failed":
        return "failed";
      case "canceled":
        return "canceled";
      case "rejected":
        return "rejected";
    }
  }

  getSnapshot(): TransferSnapshot {
    const files = this.fileProgress.map((file) => ({ ...file }));
    const bytesTransferred = files.reduce((sum, file) => sum + file.bytesTransferred, 0);
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    return {
      transferId: this.transferId,
      role: "receiver",
      status: this.computeStatus(),
      files,
      totalBytes,
      bytesTransferred,
      createdAt: this.createdAt,
      paused: this.paused,
      ...(this.error ? { error: this.error } : {}),
      canRetry: this.phase === "failed",
    };
  }

  private emitSnapshot(): TransferSnapshot {
    const snapshot = this.getSnapshot();
    this.emitter.emit("snapshot", snapshot);
    return snapshot;
  }

  private emitError(error: TransferErrorEvent): void {
    this.emitter.emit("error", error);
  }

  private sendControl(message: ReceiverControlMessage): boolean {
    const channel = this.channel;
    if (!channel || !this.channelOpen || channel.readyState !== "open") return false;
    try {
      channel.send(JSON.stringify(message));
      return true;
    } catch {
      this.channelOpen = false;
      this.emitSnapshot();
      this.signal.notify();
      return false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearAcks();
    this.detachChannel();
    this.channel = null;
    this.channelOpen = false;
    this.signal.notify();
    this.emitter.clear();
  }
}

function isQuotaError(error: unknown): boolean {
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED";
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    ((error as { name?: string }).name === "QuotaExceededError" ||
      (error as { name?: string }).name === "NS_ERROR_DOM_QUOTA_REACHED")
  );
}
