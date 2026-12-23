import type { StoredTransfer, TransferStore } from "./types.js";

function cloneRecord(record: StoredTransfer): StoredTransfer {
  return structuredClone(record);
}

function chunkKey(transferId: string, fileId: string, index: number): string {
  return `${transferId}|${fileId}|${index}`;
}

/** In-memory store used by tests and as a reference implementation. */
export class MemoryTransferStore implements TransferStore {
  private readonly transfers = new Map<string, StoredTransfer>();
  private readonly chunks = new Map<string, Blob>();

  async putTransfer(record: StoredTransfer): Promise<void> {
    this.transfers.set(record.transferId, cloneRecord(record));
  }

  async getTransfer(transferId: string): Promise<StoredTransfer | undefined> {
    const record = this.transfers.get(transferId);
    return record ? cloneRecord(record) : undefined;
  }

  async deleteTransfer(transferId: string): Promise<void> {
    this.transfers.delete(transferId);
    const prefix = `${transferId}|`;
    for (const key of [...this.chunks.keys()]) {
      if (key.startsWith(prefix)) this.chunks.delete(key);
    }
  }

  async listTransfers(): Promise<StoredTransfer[]> {
    return [...this.transfers.values()].map(cloneRecord);
  }

  async saveChunk(transferId: string, fileId: string, index: number, chunk: Blob): Promise<void> {
    this.chunks.set(chunkKey(transferId, fileId, index), chunk);
  }

  async getChunk(transferId: string, fileId: string, index: number): Promise<Blob | undefined> {
    return this.chunks.get(chunkKey(transferId, fileId, index));
  }

  async getChunkIndexes(transferId: string, fileId: string): Promise<number[]> {
    const prefix = `${transferId}|${fileId}|`;
    const indexes: number[] = [];
    for (const key of this.chunks.keys()) {
      if (!key.startsWith(prefix)) continue;
      const index = Number(key.slice(prefix.length));
      if (Number.isInteger(index)) indexes.push(index);
    }
    return indexes.sort((a, b) => a - b);
  }

  async deleteFileChunks(transferId: string, fileId: string): Promise<void> {
    const prefix = `${transferId}|${fileId}|`;
    for (const key of [...this.chunks.keys()]) {
      if (key.startsWith(prefix)) this.chunks.delete(key);
    }
  }

  /** Test helper. */
  chunkCount(): number {
    return this.chunks.size;
  }
}
