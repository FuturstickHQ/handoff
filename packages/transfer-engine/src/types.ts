import type { ChunkRange, ManifestFile, TransferManifest } from "@fosi-drop/protocol";

export type TransferStatus =
  | "idle"
  | "hashing"
  | "awaiting-accept"
  | "incoming"
  | "connecting"
  | "transferring"
  | "verifying"
  | "paused"
  | "reconnecting"
  | "completed"
  | "failed"
  | "canceled"
  | "rejected";

export type FileTransferStatus =
  | "pending"
  | "hashing"
  | "queued"
  | "pending-accept"
  | "sending"
  | "receiving"
  | "verifying"
  | "verified"
  | "failed"
  | "canceled";

export interface FileProgress {
  fileId: string;
  name: string;
  relativePath?: string;
  size: number;
  mime: string;
  status: FileTransferStatus;
  /** Bytes the peer has confirmed storing (sender) or bytes stored locally (receiver). */
  bytesTransferred: number;
  error?: string;
}

export interface TransferSnapshot {
  transferId: string | null;
  role: "sender" | "receiver";
  status: TransferStatus;
  files: FileProgress[];
  totalBytes: number;
  bytesTransferred: number;
  createdAt: number | null;
  paused: boolean;
  error?: string;
  /** True when a sender-initiated retry is possible or a receiver-initiated retry can be requested. */
  canRetry: boolean;
}

export interface TransferErrorEvent {
  code: "storage" | "protocol" | "network" | "integrity" | "unknown";
  message: string;
  fileId?: string;
  recoverable: boolean;
}

export interface SenderEvents extends Record<string, unknown> {
  snapshot: TransferSnapshot;
  error: TransferErrorEvent;
  completed: TransferSnapshot;
}

export interface ReceiverEvents extends Record<string, unknown> {
  snapshot: TransferSnapshot;
  error: TransferErrorEvent;
  completed: TransferSnapshot;
}

/** Minimal structural subset of RTCDataChannel used by the transfer engine. */
export interface TransferChannel {
  readonly readyState: string;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  send(data: string | ArrayBuffer): void;
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
}

export type StoredFileStatus = "receiving" | "verifying" | "verified" | "failed";

export interface StoredFileState {
  status: StoredFileStatus;
  error?: string;
}

export interface StoredTransfer {
  transferId: string;
  manifest: TransferManifest;
  status: "accepted" | "completed";
  files: Record<string, StoredFileState>;
  createdAt: number;
  updatedAt: number;
}

/**
 * Persistence boundary for received transfers. The web app backs this with
 * IndexedDB; tests use MemoryTransferStore. Chunks are stored as Blobs so
 * large files do not need to be held in JS memory.
 */
export interface TransferStore {
  putTransfer(record: StoredTransfer): Promise<void>;
  getTransfer(transferId: string): Promise<StoredTransfer | undefined>;
  deleteTransfer(transferId: string): Promise<void>;
  listTransfers(): Promise<StoredTransfer[]>;
  saveChunk(transferId: string, fileId: string, index: number, chunk: Blob): Promise<void>;
  getChunk(transferId: string, fileId: string, index: number): Promise<Blob | undefined>;
  getChunkIndexes(transferId: string, fileId: string): Promise<number[]>;
  deleteFileChunks(transferId: string, fileId: string): Promise<void>;
}

export interface StoredFileInfo {
  fileId: string;
  ranges: ChunkRange[];
}

export interface ManifestInput {
  name: string;
  size: number;
  type: string;
  lastModified: number;
  relativePath?: string;
}

export function manifestFileToProgress(
  file: ManifestFile,
  status: FileTransferStatus,
  bytesTransferred = 0,
  error?: string,
): FileProgress {
  return {
    fileId: file.fileId,
    name: file.name,
    ...(file.relativePath ? { relativePath: file.relativePath } : {}),
    size: file.size,
    mime: file.mime,
    status,
    bytesTransferred,
    ...(error ? { error } : {}),
  };
}

/** Computes the byte total for a sorted list of received chunk indexes. */
export function bytesForChunkIndexes(
  indexes: Iterable<number>,
  fileSize: number,
  chunkSize: number,
  chunkCount: number,
): number {
  let total = 0;
  for (const index of indexes) {
    if (index < 0 || index >= chunkCount) continue;
    if (index === chunkCount - 1) total += fileSize - chunkSize * (chunkCount - 1);
    else total += chunkSize;
  }
  return total;
}

export function bytesForRanges(
  ranges: ChunkRange[],
  fileSize: number,
  chunkSize: number,
  chunkCount: number,
): number {
  if (chunkCount === 0) return 0;
  let total = 0;
  for (const range of ranges) {
    const start = Math.max(0, range.start);
    const end = Math.min(chunkCount - 1, range.end);
    if (start > end) continue;
    const count = end - start + 1;
    total += count * chunkSize;
    // The last chunk may be shorter than chunkSize.
    if (end === chunkCount - 1) {
      const lastLength = fileSize - chunkSize * (chunkCount - 1);
      total -= chunkSize - lastLength;
    }
  }
  return total;
}
