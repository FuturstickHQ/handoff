import {
  LIMITS,
  PROTOCOL_VERSION,
  chunkCountForSize,
  encodeChunkFrame,
  expectedChunkLength,
  parseTransferControl,
  rangesToIndexSet,
  transferManifestSchema,
  type ChunkRange,
  type ManifestFile,
  type SenderControlMessage,
  type TransferManifest,
} from "@fosi-drop/protocol";
import { sanitizeFileName, sanitizeRelativePath } from "@fosi-drop/shared";
import { ChangeSignal, Emitter } from "./emitter.js";
import { sha256Blob } from "./hashing.js";
import {
  bytesForRanges,
  type FileProgress,
  type SenderEvents,
  type TransferChannel,
  type TransferErrorEvent,
  type TransferSnapshot,
  type TransferStatus,
} from "./types.js";

interface PendingFile {
  file: File;
  fileId: string;
  name: string;
  relativePath?: string;
  mime: string;
  lastModified: number;
}

type TerminalState = "completed" | "canceled" | "rejected" | "failed" | null;

export interface FileSenderOptions {
  channel?: TransferChannel | null;
  /** Override chunk size for tests. Must stay within protocol limits. */
  chunkSize?: number;
}

/**
 * Sends a fixed list of browser File objects over a reliable, ordered
 * DataChannel. Reads chunks lazily with File.slice(), limits in-flight data
 * with an application window plus bufferedAmount backpressure, and never
 * reports bytes as transferred until the receiver acknowledges storing them.
 */
export class FileSender {
  private readonly emitter = new Emitter<SenderEvents>();
  private readonly signal = new ChangeSignal();
  private readonly chunkSize: number;

  private channel: TransferChannel | null = null;
  private channelOpen = false;
  private connectionEpoch = 0;
  private boundChannel: TransferChannel | null = null;

  private pendingFiles: PendingFile[] = [];
  private files: File[] = [];
  private manifest: TransferManifest | null = null;
  private fileProgress: FileProgress[] = [];
  private transferId: string | null = null;
  private createdAt: number | null = null;

  private accepted = false;
  private awaitingReaccept = false;
  private paused = false;
  private terminal: TerminalState = null;
  private error: string | undefined;
  private phase: "idle" | "hashing" | "active" = "idle";
  private currentFileIndex = 0;
  private acked = new Set<number>();
  private inFlight = new Set<number>();
  private scanCursor = 0;

  private loopRunning = false;
  private hashAbort: AbortController | null = null;
  private disposed = false;

  constructor(options: FileSenderOptions = {}) {
    const chunkSize = options.chunkSize ?? LIMITS.DEFAULT_CHUNK_SIZE;
    if (chunkSize < LIMITS.MIN_CHUNK_SIZE || chunkSize > LIMITS.MAX_CHUNK_SIZE) {
      throw new Error("Chunk size is outside protocol limits");
    }
    this.chunkSize = chunkSize;
    if (options.channel) this.attachChannel(options.channel);
  }

  on<K extends keyof SenderEvents>(event: K, handler: (payload: SenderEvents[K]) => void): () => void {
    return this.emitter.on(event, handler);
  }

  /* ─────────────────────────── Channel lifecycle ─────────────────────────── */

  attachChannel(channel: TransferChannel | null): void {
    if (this.disposed) return;
    this.detachChannel();
    this.channel = channel;
    this.channelOpen = false;
    this.connectionEpoch += 1;
    this.inFlight.clear();
    this.scanCursor = 0;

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

  private channelListeners: {
    onOpen: () => void;
    onClose: () => void;
    onMessage: (event: MessageEvent) => void;
  } | null = null;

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
    this.inFlight.clear();
    this.scanCursor = 0;
    if (this.manifest && !this.terminal) {
      if (this.accepted) this.awaitingReaccept = true;
      this.sendManifest();
    } else if (!this.manifest && !this.terminal) {
      // No transfer state yet (first connection or a reloaded sender page).
      // Tell the receiver to drop any interrupted transfer it still holds.
      this.safeSendControl({ type: "session-reset" });
    }
    this.emitSnapshot();
    this.signal.notify();
  }

  private handleClose(): void {
    if (!this.channelOpen) return;
    this.channelOpen = false;
    this.inFlight.clear();
    this.emitSnapshot();
    this.signal.notify();
  }

  /* ─────────────────────────── Starting a transfer ─────────────────────────── */

  async start(files: File[]): Promise<void> {
    if (this.disposed) throw new Error("Sender has been disposed");
    if (this.phase !== "idle" || this.terminal) throw new Error("Transfer already started");
    if (files.length === 0) throw new Error("Select at least one file");
    if (files.length > LIMITS.MAX_FILES_PER_TRANSFER) {
      throw new Error(`Too many files (maximum ${LIMITS.MAX_FILES_PER_TRANSFER})`);
    }

    const pending: PendingFile[] = [];
    let totalBytes = 0;
    for (const file of files) {
      if (file.size > LIMITS.MAX_FILE_SIZE) throw new Error(`"${file.name}" is too large`);
      totalBytes += file.size;
      if (totalBytes > LIMITS.MAX_TOTAL_BYTES) throw new Error("Selected files exceed the total size limit");
      const rawRelative = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
      const name = sanitizeFileName(file.name);
      pending.push({
        file,
        fileId: crypto.randomUUID(),
        name,
        ...(rawRelative ? { relativePath: sanitizeRelativePath(rawRelative, name) } : {}),
        mime: (file.type || "application/octet-stream").slice(0, LIMITS.MAX_MIME_LENGTH),
        lastModified: Math.max(0, Math.floor(file.lastModified || Date.now())),
      });
    }

    this.pendingFiles = pending;
    this.files = pending.map((entry) => entry.file);
    this.transferId = crypto.randomUUID();
    this.createdAt = Date.now();
    this.phase = "hashing";
    this.fileProgress = pending.map((entry) => ({
      fileId: entry.fileId,
      name: entry.name,
      ...(entry.relativePath ? { relativePath: entry.relativePath } : {}),
      size: entry.file.size,
      mime: entry.mime,
      status: "pending",
      bytesTransferred: 0,
    }));
    this.emitSnapshot();

    const abort = new AbortController();
    this.hashAbort = abort;
    const manifestFiles: ManifestFile[] = [];

    try {
      for (let i = 0; i < pending.length; i += 1) {
        if (this.terminal) return;
        const entry = pending[i]!;
        const progress = this.fileProgress[i]!;
        progress.status = "hashing";
        this.emitSnapshot();
        const digest = await sha256Blob(entry.file, { signal: abort.signal });
        if (this.terminal) return;
        manifestFiles.push({
          fileId: entry.fileId,
          name: entry.name,
          ...(entry.relativePath ? { relativePath: entry.relativePath } : {}),
          size: entry.file.size,
          mime: entry.mime,
          lastModified: entry.lastModified,
          sha256: digest,
        });
        progress.status = "queued";
        this.emitSnapshot();
      }
    } catch {
      if (this.terminal) return; // canceled while hashing
      this.failWith("unknown", "Could not read the selected files. They may have moved or become unavailable.", true);
      return;
    } finally {
      this.hashAbort = null;
    }

    if (this.terminal || !this.transferId) return;

    const manifest: TransferManifest = {
      type: "manifest",
      protocolVersion: PROTOCOL_VERSION,
      transferId: this.transferId,
      files: manifestFiles,
      totalBytes,
      chunkSize: this.chunkSize,
    };
    try {
      transferManifestSchema.parse(manifest);
    } catch {
      this.failWith("protocol", "The selected files cannot be represented in a transfer manifest.", false);
      return;
    }

    this.manifest = manifest;
    this.phase = "active";
    this.emitSnapshot();
    if (this.channelOpen) this.sendManifest();
    this.signal.notify();
  }

  private sendManifest(): void {
    if (!this.manifest || !this.transferId) return;
    this.safeSendControl(this.manifest);
  }

  /* ─────────────────────────── Sending loop ─────────────────────────── */

  private startLoop(): void {
    if (this.loopRunning || this.disposed) return;
    this.loopRunning = true;
    void this.runLoop()
      .catch((error) => {
        console.error("[transfer-engine] sender loop error", error);
        if (!this.terminal) this.failWith("unknown", "The transfer stopped unexpectedly.", true);
      })
      .finally(() => {
        this.loopRunning = false;
        // A retry may have cleared the terminal state while the previous loop was exiting.
        if (!this.disposed && !this.terminal && this.accepted && this.manifest) {
          queueMicrotask(() => this.startLoop());
        }
      });
  }

  private async waitUntil(predicate: () => boolean): Promise<void> {
    while (!predicate() && !this.disposed) {
      await this.signal.wait(200);
    }
  }

  private async runLoop(): Promise<void> {
    while (!this.disposed && !this.terminal) {
      await this.waitUntil(
        () =>
          this.terminal !== null ||
          (this.accepted &&
            !this.awaitingReaccept &&
            this.channelOpen &&
            !this.paused &&
            this.manifest !== null),
      );
      if (this.disposed || this.terminal || !this.manifest) return;

      const manifest = this.manifest;
      const fileIndex = this.currentFileIndex;
      if (fileIndex >= manifest.files.length) {
        this.finishCompleted();
        return;
      }

      const fileInfo = manifest.files[fileIndex]!;
      const progress = this.fileProgress[fileIndex]!;
      const file = this.files[fileIndex]!;
      const chunkCount = chunkCountForSize(fileInfo.size, manifest.chunkSize);

      if (progress.status === "verified") {
        this.currentFileIndex += 1;
        this.acked.clear();
        this.inFlight.clear();
        this.scanCursor = 0;
        continue;
      }
      if (progress.status === "failed") {
        await this.signal.wait();
        continue;
      }

      if (progress.status !== "sending" && progress.status !== "verifying") {
        progress.status = "sending";
        this.emitSnapshot();
      }

      let sendError = false;
      while (!this.disposed && !this.terminal) {
        if (
          !this.accepted ||
          this.awaitingReaccept ||
          !this.channelOpen ||
          this.paused ||
          this.currentFileIndex !== fileIndex ||
          (progress.status as FileProgress["status"]) === "failed" ||
          (progress.status as FileProgress["status"]) === "verified"
        ) {
          break;
        }
        const channel = this.channel;
        if (!channel) break;

        if (this.inFlight.size >= LIMITS.SEND_WINDOW_CHUNKS) break;

        const nextIndex = this.nextUnsentIndex(chunkCount);
        if (nextIndex === -1) break;

        if (channel.bufferedAmount >= LIMITS.BUFFER_HIGH_WATER) {
          await this.signal.wait(20);
          continue;
        }

        const offset = nextIndex * manifest.chunkSize;
        const length = expectedChunkLength(fileInfo.size, manifest.chunkSize, nextIndex, chunkCount);
        const epoch = this.connectionEpoch;

        let buffer: ArrayBuffer;
        try {
          buffer = await file.slice(offset, offset + length).arrayBuffer();
        } catch {
          if (!this.terminal) {
            this.markFileFailed(
              fileIndex,
              "Could not read the file. It may have moved, changed, or become unavailable.",
            );
          }
          sendError = true;
          break;
        }
        if (this.disposed || this.terminal) return;
        if (
          epoch !== this.connectionEpoch ||
          !this.channelOpen ||
          !this.accepted ||
          this.awaitingReaccept ||
          this.paused ||
          this.currentFileIndex !== fileIndex ||
          (progress.status as FileProgress["status"]) !== "sending"
        ) {
          break;
        }
        if (buffer.byteLength !== length) {
          this.markFileFailed(fileIndex, "The file changed while it was being transferred.");
          sendError = true;
          break;
        }

        try {
          const frame = encodeChunkFrame(
            { t: manifest.transferId, f: fileInfo.fileId, i: nextIndex },
            buffer,
          );
          channel.send(frame);
          this.inFlight.add(nextIndex);
          this.scanCursor = nextIndex + 1;
        } catch {
          // The DataChannel went away mid-send. The loop will wait for a new channel.
          this.channelOpen = false;
          this.inFlight.clear();
          this.emitSnapshot();
          this.signal.notify();
          break;
        }
      }

      if (this.disposed || this.terminal || sendError) return;

      if (
        progress.status === "sending" &&
        this.nextUnsentIndex(chunkCount) === -1 &&
        this.inFlight.size === 0
      ) {
        progress.status = "verifying";
        this.emitSnapshot();
      }

      // Wake on ACK / verification / state changes. The short timeout is a
      // safety net for bufferedAmount draining without a low-water event.
      await this.signal.wait(progress.status === "verifying" ? 500 : 100);
    }
  }

  private nextUnsentIndex(chunkCount: number): number {
    while (this.scanCursor < chunkCount) {
      const index = this.scanCursor;
      if (!this.acked.has(index) && !this.inFlight.has(index)) return index;
      this.scanCursor += 1;
    }
    return -1;
  }

  /* ─────────────────────────── Incoming control messages ─────────────────────────── */

  private handleMessage(event: MessageEvent): void {
    if (typeof event.data !== "string") return;
    const message = parseTransferControl(event.data);
    // session-reset only travels sender → receiver; ignore it if it ever arrives here.
    if (!message || message.type === "session-reset") return;
    if (!this.transferId || message.transferId !== this.transferId) return;

    switch (message.type) {
      case "manifest-accept":
        this.handleManifestAccept(message.received);
        break;
      case "manifest-reject":
        if (!this.terminal && (!this.accepted || this.awaitingReaccept)) {
          this.terminal = "rejected";
          this.error = message.reason || "The receiver declined this transfer.";
          this.emitSnapshot();
          this.signal.notify();
        }
        break;
      case "chunk-ack":
        this.handleChunkAck(message.fileId, message.indexes);
        break;
      case "file-verified":
        this.handleFileVerified(message.fileId);
        break;
      case "file-failed":
        this.handleFileFailed(message.fileId, message.reason, message.message);
        break;
      case "retry-file":
        this.handleRetryRequest(message.fileId);
        break;
      case "transfer-pause":
        this.applyRemotePause();
        break;
      case "transfer-resume":
        this.applyRemoteResume();
        break;
      case "transfer-cancel":
        this.handleRemoteCancel();
        break;
      case "transfer-error":
        this.handleRemoteError(message.message);
        break;
      default:
        break;
    }
  }

  private handleManifestAccept(
    received: Array<{ fileId: string; ranges: ChunkRange[] }>,
  ): void {
    if (this.terminal || !this.manifest) return;
    const wasAccepted = this.accepted;
    this.accepted = true;
    this.awaitingReaccept = false;
    this.applyReceivedState(received);
    this.emitSnapshot();
    this.signal.notify();
    if (!wasAccepted) this.startLoop();
  }

  private applyReceivedState(received: Array<{ fileId: string; ranges: ChunkRange[] }>): void {
    if (!this.manifest) return;
    const fileInfo = this.manifest.files[this.currentFileIndex];
    const progress = this.fileProgress[this.currentFileIndex];
    this.acked.clear();
    this.inFlight.clear();
    this.scanCursor = 0;
    if (!fileInfo || !progress) return;
    const entry = received.find((item) => item.fileId === fileInfo.fileId);
    if (!entry) {
      progress.bytesTransferred = 0;
      return;
    }
    const chunkCount = chunkCountForSize(fileInfo.size, this.manifest.chunkSize);
    this.acked = rangesToIndexSet(entry.ranges, chunkCount);
    progress.bytesTransferred = bytesForRanges(
      entry.ranges,
      fileInfo.size,
      this.manifest.chunkSize,
      chunkCount,
    );
    if (progress.status === "verifying" || progress.status === "sending") {
      progress.status = "sending";
    }
  }

  private handleChunkAck(fileId: string, indexes: number[]): void {
    if (!this.manifest || !this.accepted || this.terminal) return;
    const fileInfo = this.manifest.files[this.currentFileIndex];
    const progress = this.fileProgress[this.currentFileIndex];
    if (!fileInfo || !progress || fileInfo.fileId !== fileId) return;
    if (progress.status !== "sending" && progress.status !== "verifying") return;

    const chunkCount = chunkCountForSize(fileInfo.size, this.manifest.chunkSize);
    let changed = false;
    for (const index of indexes) {
      if (index < 0 || index >= chunkCount || this.acked.has(index)) continue;
      this.acked.add(index);
      this.inFlight.delete(index);
      const length = expectedChunkLength(fileInfo.size, this.manifest.chunkSize, index, chunkCount);
      progress.bytesTransferred = Math.min(fileInfo.size, progress.bytesTransferred + length);
      changed = true;
    }
    if (!changed) return;
    if (progress.status === "verifying") progress.status = "sending";
    this.emitSnapshot();
    this.signal.notify();
  }

  private handleFileVerified(fileId: string): void {
    if (!this.manifest || !this.accepted || this.terminal) return;
    const index = this.manifest.files.findIndex((file) => file.fileId === fileId);
    if (index === -1) return;
    const progress = this.fileProgress[index]!;
    if (progress.status === "verified") return;
    if (index !== this.currentFileIndex) return;

    progress.status = "verified";
    progress.bytesTransferred = progress.size;
    progress.error = undefined;
    this.currentFileIndex += 1;
    this.acked.clear();
    this.inFlight.clear();
    this.scanCursor = 0;

    if (this.currentFileIndex >= this.manifest.files.length) {
      this.finishCompleted();
    } else {
      this.emitSnapshot();
      this.signal.notify();
    }
  }

  private handleFileFailed(
    fileId: string,
    reason: "integrity" | "storage" | "invalid" | "unknown",
    message?: string,
  ): void {
    if (!this.manifest || this.terminal) return;
    const index = this.manifest.files.findIndex((file) => file.fileId === fileId);
    if (index === -1 || index !== this.currentFileIndex) return;
    const fallback =
      reason === "integrity"
        ? "Integrity check failed. The file was corrupted in transit."
        : reason === "storage"
          ? "The receiving device ran out of storage."
          : reason === "invalid"
            ? "The receiver rejected malformed file data."
            : "The receiver could not complete this file.";
    this.markFileFailed(index, message || fallback, reason);
  }

  private markFileFailed(
    index: number,
    message: string,
    reason: "integrity" | "storage" | "invalid" | "unknown" = "unknown",
  ): void {
    const progress = this.fileProgress[index];
    if (!progress || this.terminal) return;
    progress.status = "failed";
    progress.error = message;
    this.terminal = "failed";
    this.error = message;
    const errorCode: TransferErrorEvent["code"] =
      reason === "storage" ? "storage" : reason === "integrity" ? "integrity" : reason === "invalid" ? "protocol" : "unknown";
    this.emitError({ code: errorCode, message, fileId: progress.fileId, recoverable: true });
    this.emitSnapshot();
    this.signal.notify();
  }

  private handleRetryRequest(fileId: string): void {
    if (!this.manifest || this.terminal === "canceled" || this.terminal === "rejected") return;
    const index = this.manifest.files.findIndex((file) => file.fileId === fileId);
    if (index === -1) return;
    this.resetFileForRetry(index);
    this.emitSnapshot();
    this.signal.notify();
    if (this.accepted && !this.awaitingReaccept && this.channelOpen && !this.paused) this.startLoop();
  }

  /** Sender-initiated retry. Valid when the current file failed. */
  retryFile(fileId: string): void {
    if (!this.manifest || this.terminal !== "failed") return;
    const index = this.manifest.files.findIndex((file) => file.fileId === fileId);
    if (index === -1) return;
    this.resetFileForRetry(index);
    this.safeSendControl({ type: "file-reset", transferId: this.manifest.transferId, fileId });
    this.emitSnapshot();
    this.signal.notify();
    this.startLoop();
  }

  private resetFileForRetry(index: number): void {
    const progress = this.fileProgress[index];
    if (!progress) return;
    progress.status = "sending";
    progress.bytesTransferred = 0;
    progress.error = undefined;
    this.currentFileIndex = index;
    this.acked.clear();
    this.inFlight.clear();
    this.scanCursor = 0;
    this.terminal = null;
    this.error = undefined;
  }

  /* ─────────────────────────── Controls ─────────────────────────── */

  pause(): void {
    if (this.terminal || !this.manifest || !this.accepted || this.paused) return;
    this.paused = true;
    if (this.transferId) {
      this.safeSendControl({ type: "transfer-pause", transferId: this.transferId });
    }
    this.emitSnapshot();
    this.signal.notify();
  }

  resume(): void {
    if (this.terminal || !this.paused) return;
    this.paused = false;
    if (this.transferId) {
      this.safeSendControl({ type: "transfer-resume", transferId: this.transferId });
    }
    this.emitSnapshot();
    this.signal.notify();
  }

  cancel(): void {
    if (this.terminal === "completed" || this.terminal === "canceled" || this.terminal === "rejected") {
      return;
    }
    this.terminal = "canceled";
    this.paused = false;
    this.error = undefined;
    this.hashAbort?.abort();
    if (this.transferId) {
      this.safeSendControl({ type: "transfer-cancel", transferId: this.transferId, reason: "user" });
    }
    this.emitSnapshot();
    this.signal.notify();
  }

  private applyRemotePause(): void {
    if (this.terminal || !this.manifest || this.paused) return;
    this.paused = true;
    this.emitSnapshot();
    this.signal.notify();
  }

  private applyRemoteResume(): void {
    if (this.terminal || !this.paused) return;
    this.paused = false;
    this.emitSnapshot();
    this.signal.notify();
  }

  private handleRemoteCancel(): void {
    if (this.terminal === "completed" || this.terminal === "canceled") return;
    this.terminal = "canceled";
    this.paused = false;
    this.error = "The receiver canceled the transfer.";
    this.hashAbort?.abort();
    this.emitSnapshot();
    this.signal.notify();
  }

  private handleRemoteError(message?: string): void {
    if (this.terminal || !this.manifest) return;
    const index = this.currentFileIndex;
    const progress = this.fileProgress[index];
    if (!progress) return;
    this.markFileFailed(index, message || "The receiver reported a transfer error.");
  }

  private finishCompleted(): void {
    if (this.terminal === "completed") return;
    this.terminal = "completed";
    this.paused = false;
    this.error = undefined;
    const snapshot = this.emitSnapshot();
    this.emitter.emit("completed", snapshot);
    this.signal.notify();
  }

  private failWith(
    code: TransferErrorEvent["code"],
    message: string,
    recoverable: boolean,
  ): void {
    if (this.terminal) return;
    this.terminal = "failed";
    this.error = message;
    this.emitError({ code, message, recoverable });
    this.emitSnapshot();
    this.signal.notify();
  }

  private emitError(error: TransferErrorEvent): void {
    this.emitter.emit("error", error);
  }

  private safeSendControl(message: SenderControlMessage): boolean {
    const channel = this.channel;
    if (!channel || !this.channelOpen || channel.readyState !== "open") return false;
    try {
      channel.send(JSON.stringify(message));
      return true;
    } catch {
      this.channelOpen = false;
      this.inFlight.clear();
      this.emitSnapshot();
      this.signal.notify();
      return false;
    }
  }

  /* ─────────────────────────── Snapshot / lifecycle ─────────────────────────── */

  private computeStatus(): TransferStatus {
    if (this.terminal) return this.terminal;
    if (this.phase === "hashing") return "hashing";
    if (!this.manifest) return "idle";
    if (!this.accepted) return this.channelOpen ? "awaiting-accept" : "connecting";
    if (!this.channelOpen || this.awaitingReaccept) return "reconnecting";
    if (this.paused) return "paused";
    if (this.fileProgress.some((file) => file.status === "verifying")) return "verifying";
    return "transferring";
  }

  getSnapshot(): TransferSnapshot {
    const files = this.fileProgress.map((file) => ({ ...file }));
    const bytesTransferred = files.reduce((sum, file) => sum + file.bytesTransferred, 0);
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    return {
      transferId: this.transferId,
      role: "sender",
      status: this.computeStatus(),
      files,
      totalBytes,
      bytesTransferred,
      createdAt: this.createdAt,
      paused: this.paused,
      ...(this.error ? { error: this.error } : {}),
      canRetry: this.terminal === "failed",
    };
  }

  private emitSnapshot(): TransferSnapshot {
    const snapshot = this.getSnapshot();
    this.emitter.emit("snapshot", snapshot);
    return snapshot;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hashAbort?.abort();
    this.detachChannel();
    this.channel = null;
    this.channelOpen = false;
    this.signal.notify();
    this.emitter.clear();
  }
}

// Keep the unused import type referenced for documentation tooling.
export type { ManifestFile };
