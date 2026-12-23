// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import type { StoredTransfer } from "@fosi-drop/transfer-engine";
import {
  IndexedDbTransferStore,
  PARTIAL_TRANSFER_TTL_MS,
  getTransferStore,
  resetTransferStoreForTests,
} from "../src/lib/transferStore";

const FILE_A = "11111111-1111-4111-8111-111111111111";
const FILE_B = "22222222-2222-4222-8222-222222222222";

function makeRecord(
  transferId: string,
  overrides: Partial<StoredTransfer> = {},
): StoredTransfer {
  const now = Date.now();
  return {
    transferId,
    manifest: {
      type: "manifest",
      protocolVersion: 1,
      transferId,
      files: [
        {
          fileId: FILE_A,
          name: "a.bin",
          size: 4,
          mime: "application/octet-stream",
          lastModified: 1_700_000_000_000,
          sha256: "a".repeat(64),
        },
        {
          fileId: FILE_B,
          name: "b.bin",
          size: 4,
          mime: "application/octet-stream",
          lastModified: 1_700_000_000_000,
          sha256: "b".repeat(64),
        },
      ],
      totalBytes: 8,
      chunkSize: 64 * 1024,
    },
    status: "accepted",
    files: {
      [FILE_A]: { status: "receiving" },
      [FILE_B]: { status: "receiving" },
    },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("IndexedDbTransferStore", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    resetTransferStoreForTests();
  });

  it("round-trips transfer metadata and chunks", async () => {
    const store = new IndexedDbTransferStore();
    expect(store.persistent).toBe(true);
    const record = makeRecord("transfer-1");
    await store.putTransfer(record);
    expect(await store.getTransfer("transfer-1")).toEqual(record);
    expect(await store.getTransfer("missing")).toBeUndefined();
    expect(await store.listTransfers()).toHaveLength(1);

    await store.saveChunk("transfer-1", FILE_A, 2, new Blob(["two"]));
    await store.saveChunk("transfer-1", FILE_A, 0, new Blob(["zero"]));
    await store.saveChunk("transfer-1", FILE_A, 1, new Blob(["one"]));
    await store.saveChunk("transfer-1", FILE_B, 0, new Blob(["bee"]));

    expect(await store.getChunkIndexes("transfer-1", FILE_A)).toEqual([0, 1, 2]);
    expect(await (await store.getChunk("transfer-1", FILE_A, 1))?.text()).toBe("one");
    expect(await store.getChunk("transfer-1", FILE_A, 9)).toBeUndefined();

    await store.deleteFileChunks("transfer-1", FILE_A);
    expect(await store.getChunkIndexes("transfer-1", FILE_A)).toEqual([]);
    expect(await store.getChunkIndexes("transfer-1", FILE_B)).toEqual([0]);

    // Overwriting an existing chunk replaces its data.
    await store.saveChunk("transfer-1", FILE_B, 0, new Blob(["BEE"]));
    expect(await (await store.getChunk("transfer-1", FILE_B, 0))?.text()).toBe("BEE");
  });

  it("deletes a transfer together with all of its chunks", async () => {
    const store = new IndexedDbTransferStore();
    await store.putTransfer(makeRecord("transfer-1"));
    await store.putTransfer(makeRecord("transfer-2"));
    await store.saveChunk("transfer-1", FILE_A, 0, new Blob(["x"]));
    await store.saveChunk("transfer-2", FILE_A, 0, new Blob(["y"]));

    await store.deleteTransfer("transfer-1");

    expect(await store.listTransfers()).toHaveLength(1);
    expect(await store.getChunkIndexes("transfer-1", FILE_A)).toEqual([]);
    expect(await store.getChunkIndexes("transfer-2", FILE_A)).toEqual([0]);
  });

  it("prunes stale partial transfers while keeping fresh and completed ones", async () => {
    const store = new IndexedDbTransferStore();
    const old = Date.now() - PARTIAL_TRANSFER_TTL_MS - 5_000;
    await store.putTransfer(makeRecord("stale-partial", { updatedAt: old, createdAt: old }));
    await store.putTransfer(makeRecord("stale-completed", { status: "completed", updatedAt: old, createdAt: old }));
    await store.putTransfer(makeRecord("fresh-partial"));
    await store.saveChunk("stale-partial", FILE_A, 0, new Blob(["old"]));

    const removed = await store.pruneStaleTransfers();
    expect(removed).toBe(1);
    const remaining = (await store.listTransfers()).map((item) => item.transferId).sort();
    expect(remaining).toEqual(["fresh-partial", "stale-completed"]);
    expect(await store.getChunkIndexes("stale-partial", FILE_A)).toEqual([]);
  });

  it("deleteAll clears every transfer and chunk", async () => {
    const store = new IndexedDbTransferStore();
    await store.putTransfer(makeRecord("t1"));
    await store.putTransfer(makeRecord("t2"));
    await store.saveChunk("t1", FILE_A, 0, new Blob(["data"]));

    await store.deleteAll();

    expect(await store.listTransfers()).toEqual([]);
    expect(await store.getChunkIndexes("t1", FILE_A)).toEqual([]);
  });

  it("getTransferStore returns a shared persistent instance in the browser environment", () => {
    const first = getTransferStore();
    expect(first).toBeInstanceOf(IndexedDbTransferStore);
    expect(first.persistent).toBe(true);
    expect(getTransferStore()).toBe(first);
    resetTransferStoreForTests();
    expect(getTransferStore()).not.toBe(first);
  });
});
