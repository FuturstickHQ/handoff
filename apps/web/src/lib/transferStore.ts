import {
  MemoryTransferStore,
  type StoredTransfer,
  type TransferStore,
} from "@fosi-drop/transfer-engine";

const DB_NAME = "fosi-drop";
const DB_VERSION = 1;
const TRANSFERS = "transfers";
const CHUNKS = "chunks";
const CHUNK_BY_TRANSFER = "byTransfer";
const CHUNK_BY_FILE = "byFile";

/** Partial (never completed) transfers are discarded after this long. */
export const PARTIAL_TRANSFER_TTL_MS = 72 * 60 * 60 * 1000;

export interface AppTransferStore extends TransferStore {
  readonly persistent: boolean;
  pruneStaleTransfers(maxAgeMs?: number): Promise<number>;
  deleteAll(): Promise<void>;
  listTransfers(): Promise<StoredTransfer[]>;
}

interface ChunkRecord {
  transferId: string;
  fileId: string;
  index: number;
  data: Blob;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(TRANSFERS)) {
        db.createObjectStore(TRANSFERS, { keyPath: "transferId" });
      }
      if (!db.objectStoreNames.contains(CHUNKS)) {
        const chunks = db.createObjectStore(CHUNKS, { keyPath: ["transferId", "fileId", "index"] });
        chunks.createIndex(CHUNK_BY_TRANSFER, "transferId", { unique: false });
        chunks.createIndex(CHUNK_BY_FILE, ["transferId", "fileId"], { unique: false });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("Could not open local storage"));
    request.onblocked = () => reject(new Error("Local storage is blocked by another tab"));
  });
}

/**
 * IndexedDB-backed TransferStore. Each chunk is persisted as its own record
 * holding a Blob so memory use stays bounded for large files.
 */
export class IndexedDbTransferStore implements AppTransferStore {
  readonly persistent = true;
  private dbPromise: Promise<IDBDatabase> | null = null;

  private db(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = openDatabase().catch((error) => {
        this.dbPromise = null;
        throw error;
      });
    }
    return this.dbPromise;
  }

  async putTransfer(record: StoredTransfer): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(TRANSFERS, "readwrite");
    const done = transactionDone(tx);
    tx.objectStore(TRANSFERS).put(record);
    await done;
  }

  async getTransfer(transferId: string): Promise<StoredTransfer | undefined> {
    const db = await this.db();
    const tx = db.transaction(TRANSFERS, "readonly");
    const done = transactionDone(tx);
    const record = await requestToPromise<StoredTransfer | undefined>(
      tx.objectStore(TRANSFERS).get(transferId),
    );
    await done;
    return record;
  }

  async listTransfers(): Promise<StoredTransfer[]> {
    const db = await this.db();
    const tx = db.transaction(TRANSFERS, "readonly");
    const done = transactionDone(tx);
    const records = await requestToPromise<StoredTransfer[]>(tx.objectStore(TRANSFERS).getAll());
    await done;
    return records;
  }

  async deleteTransfer(transferId: string): Promise<void> {
    const db = await this.db();
    const tx = db.transaction([TRANSFERS, CHUNKS], "readwrite");
    const done = transactionDone(tx);
    tx.objectStore(TRANSFERS).delete(transferId);
    const index = tx.objectStore(CHUNKS).index(CHUNK_BY_TRANSFER);
    const cursorRequest = index.openKeyCursor(IDBKeyRange.only(transferId));
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) return;
      tx.objectStore(CHUNKS).delete(cursor.primaryKey);
      cursor.continue();
    };
    await done;
  }

  async saveChunk(transferId: string, fileId: string, index: number, chunk: Blob): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(CHUNKS, "readwrite");
    const done = transactionDone(tx);
    const record: ChunkRecord = { transferId, fileId, index, data: chunk };
    tx.objectStore(CHUNKS).put(record);
    await done;
  }

  async getChunk(transferId: string, fileId: string, index: number): Promise<Blob | undefined> {
    const db = await this.db();
    const tx = db.transaction(CHUNKS, "readonly");
    const done = transactionDone(tx);
    const record = await requestToPromise<ChunkRecord | undefined>(
      tx.objectStore(CHUNKS).get([transferId, fileId, index]),
    );
    await done;
    return record?.data;
  }

  async getChunkIndexes(transferId: string, fileId: string): Promise<number[]> {
    const db = await this.db();
    const tx = db.transaction(CHUNKS, "readonly");
    const done = transactionDone(tx);
    const index = tx.objectStore(CHUNKS).index(CHUNK_BY_FILE);
    const keys = await requestToPromise<IDBValidKey[]>(
      index.getAllKeys(IDBKeyRange.only([transferId, fileId])),
    );
    await done;
    const indexes: number[] = [];
    for (const key of keys) {
      if (Array.isArray(key) && typeof key[2] === "number") indexes.push(key[2]);
    }
    return indexes.sort((a, b) => a - b);
  }

  async deleteFileChunks(transferId: string, fileId: string): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(CHUNKS, "readwrite");
    const done = transactionDone(tx);
    const index = tx.objectStore(CHUNKS).index(CHUNK_BY_FILE);
    const cursorRequest = index.openKeyCursor(IDBKeyRange.only([transferId, fileId]));
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) return;
      tx.objectStore(CHUNKS).delete(cursor.primaryKey);
      cursor.continue();
    };
    await done;
  }

  /** Removes partial transfers that have not been updated within maxAgeMs. */
  async pruneStaleTransfers(maxAgeMs = PARTIAL_TRANSFER_TTL_MS): Promise<number> {
    const now = Date.now();
    const transfers = await this.listTransfers();
    let removed = 0;
    for (const transfer of transfers) {
      if (transfer.status === "accepted" && now - transfer.updatedAt > maxAgeMs) {
        await this.deleteTransfer(transfer.transferId);
        removed += 1;
      }
    }
    return removed;
  }

  /** Deletes every stored transfer and chunk (used by "clear local data"). */
  async deleteAll(): Promise<void> {
    const transfers = await this.listTransfers();
    for (const transfer of transfers) {
      await this.deleteTransfer(transfer.transferId);
    }
  }
}

/** In-memory fallback for environments where IndexedDB is unavailable. */
class MemoryAppTransferStore extends MemoryTransferStore implements AppTransferStore {
  readonly persistent = false;

  async pruneStaleTransfers(maxAgeMs = PARTIAL_TRANSFER_TTL_MS): Promise<number> {
    const now = Date.now();
    const transfers = await this.listTransfers();
    let removed = 0;
    for (const transfer of transfers) {
      if (transfer.status === "accepted" && now - transfer.updatedAt > maxAgeMs) {
        await this.deleteTransfer(transfer.transferId);
        removed += 1;
      }
    }
    return removed;
  }

  async deleteAll(): Promise<void> {
    for (const transfer of await this.listTransfers()) {
      await this.deleteTransfer(transfer.transferId);
    }
  }
}

let singleton: AppTransferStore | null = null;

export function getTransferStore(): AppTransferStore {
  if (!singleton) {
    singleton = typeof indexedDB !== "undefined" ? new IndexedDbTransferStore() : new MemoryAppTransferStore();
  }
  return singleton;
}

/** Test helper. */
export function resetTransferStoreForTests(): void {
  singleton = null;
}
