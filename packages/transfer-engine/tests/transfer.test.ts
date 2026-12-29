import { describe, expect, it } from "vitest";
import { LIMITS, chunkCountForSize } from "@fosi-drop/protocol";
import { FileReceiver } from "../src/receiver.js";
import { FileSender } from "../src/sender.js";
import { MemoryTransferStore } from "../src/memory-store.js";
import { sha256Text } from "../src/hashing.js";
import type { TransferStore } from "../src/types.js";
import { createChannelPair, type ChannelPairOptions } from "./fake-channel.js";

async function waitFor(predicate: () => boolean, timeoutMs = 8000, label = "condition"): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function readBlobText(blob: Blob): Promise<string> {
  return await blob.text();
}

function makeFile(name: string, content: string | Uint8Array, type = "text/plain"): File {
  return new File([content as BlobPart], name, { type, lastModified: 1_700_000_000_000 });
}

interface HarnessOptions extends ChannelPairOptions {
  chunkSize?: number;
  store?: MemoryTransferStore;
}

function createHarness(options: HarnessOptions = {}) {
  const pair = createChannelPair(options);
  const store = options.store ?? new MemoryTransferStore();
  const sender = new FileSender({ channel: pair.a, chunkSize: options.chunkSize });
  const receiver = new FileReceiver({ channel: pair.b, store });
  return { pair, store, sender, receiver };
}

async function runTransfer(
  harness: ReturnType<typeof createHarness>,
  files: File[],
  opts: { accept?: boolean } = {},
): Promise<void> {
  const { sender, receiver } = harness;
  await sender.start(files);
  await waitFor(() => receiver.getSnapshot().status === "incoming", 8000, "incoming manifest");
  if (opts.accept !== false) await receiver.acceptIncoming();
  await waitFor(
    () => sender.getSnapshot().status === "completed" && receiver.getSnapshot().status === "completed",
    15000,
    "transfer completion",
  );
}

describe("transfer engine — basic transfers", () => {
  it("transfers a single file and verifies SHA-256", async () => {
    const harness = createHarness();
    const file = makeFile("hello.txt", "hello from FOSI Drop");
    await runTransfer(harness, [file]);

    const receiverSnapshot = harness.receiver.getSnapshot();
    expect(receiverSnapshot.files[0]?.status).toBe("verified");
    expect(receiverSnapshot.bytesTransferred).toBe(file.size);
    const blob = await harness.receiver.getFileBlob(receiverSnapshot.files[0]!.fileId);
    expect(await readBlobText(blob)).toBe("hello from FOSI Drop");
    expect(receiverSnapshot.files[0]?.fileId).toBeTruthy();

    const senderSnapshot = harness.sender.getSnapshot();
    expect(senderSnapshot.bytesTransferred).toBe(file.size);
    expect(senderSnapshot.files[0]?.status).toBe("verified");
    harness.sender.dispose();
    harness.receiver.dispose();
  });

  it("transfers multiple files including empty files, binary data and duplicate names", async () => {
    const harness = createHarness({ chunkSize: 16 * 1024 });
    const bytes = new Uint8Array(100_000);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 31) % 256;
    const files = [
      makeFile("empty.txt", new Uint8Array(0)),
      makeFile("photo.bin", bytes, "application/octet-stream"),
      makeFile("photo.bin", "duplicate name, different content"),
      makeFile("notes.md", "# Notes\n\n" + "line\n".repeat(5000), "text/markdown"),
    ];
    await runTransfer(harness, files);

    const snapshot = harness.receiver.getSnapshot();
    expect(snapshot.files.map((f) => f.status)).toEqual(["verified", "verified", "verified", "verified"]);
    expect(snapshot.bytesTransferred).toBe(snapshot.totalBytes);

    const empty = await harness.receiver.getFileBlob(snapshot.files[0]!.fileId);
    expect(empty.size).toBe(0);
    const binary = new Uint8Array(await (await harness.receiver.getFileBlob(snapshot.files[1]!.fileId)).arrayBuffer());
    expect(binary).toEqual(bytes);
    const duplicate = await readBlobText(await harness.receiver.getFileBlob(snapshot.files[2]!.fileId));
    expect(duplicate).toBe("duplicate name, different content");
    const notes = await readBlobText(await harness.receiver.getFileBlob(snapshot.files[3]!.fileId));
    expect(notes.startsWith("# Notes\n\nline\n")).toBe(true);
    expect(snapshot.files[2]?.name).toBe("photo.bin");
    harness.sender.dispose();
    harness.receiver.dispose();
  });

  it("uses bounded chunks and backpressure for larger files", async () => {
    const chunkSize = 16 * 1024;
    const harness = createHarness({ chunkSize, latencyMs: 1 });
    const size = 2 * 1024 * 1024 + 123;
    const data = new Uint8Array(size);
    for (let i = 0; i < size; i += 37) data[i] = i % 251;
    const file = makeFile("large.bin", data, "application/octet-stream");
    await runTransfer(harness, [file]);

    const snapshot = harness.receiver.getSnapshot();
    expect(snapshot.files[0]?.status).toBe("verified");
    const blob = await harness.receiver.getFileBlob(snapshot.files[0]!.fileId);
    expect(blob.size).toBe(size);
    const result = new Uint8Array(await blob.arrayBuffer());
    expect(result[0]).toBe(data[0]);
    expect(result[1000]).toBe(data[1000]);
    expect(result[size - 1]).toBe(data[size - 1]);
    expect(await sha256Text("x")).toHaveLength(64);
    expect(await harness.store.getChunkIndexes(snapshot.transferId!, snapshot.files[0]!.fileId)).toHaveLength(
      chunkCountForSize(size, chunkSize),
    );
    // Window (12 chunks) + one chunk read in flight stays well below high-water + chunk.
    expect(harness.pair.a.peakBufferedAmount).toBeLessThanOrEqual(
      LIMITS.SEND_WINDOW_CHUNKS * chunkSize + LIMITS.BUFFER_HIGH_WATER + chunkSize,
    );
    harness.sender.dispose();
    harness.receiver.dispose();
  });

  it("requires explicit acceptance and reports rejection to the sender", async () => {
    const harness = createHarness();
    const file = makeFile("secret.txt", "wait for approval");
    await harness.sender.start([file]);
    await waitFor(() => harness.receiver.getSnapshot().status === "incoming");
    expect(harness.sender.getSnapshot().status).toBe("awaiting-accept");
    expect(harness.store.chunkCount()).toBe(0);
    expect(await harness.store.listTransfers()).toHaveLength(0);

    harness.receiver.rejectIncoming();
    await waitFor(() => harness.sender.getSnapshot().status === "rejected");
    expect(harness.sender.getSnapshot().files[0]?.status).toBe("queued");
    expect(harness.store.chunkCount()).toBe(0);
    harness.sender.dispose();
    harness.receiver.dispose();
  });
});

describe("transfer engine — reliability and recovery", () => {
  it("pauses and resumes without fabricating progress", async () => {
    const chunkSize = 16 * 1024;
    const harness = createHarness({ chunkSize, latencyMs: 2 });
    const data = new Uint8Array(1024 * 1024);
    for (let i = 0; i < data.length; i += 1) data[i] = i % 256;
    const file = makeFile("pause.bin", data, "application/octet-stream");
    await harness.sender.start([file]);
    await waitFor(() => harness.receiver.getSnapshot().status === "incoming");
    await harness.receiver.acceptIncoming();
    await waitFor(() => harness.sender.getSnapshot().bytesTransferred > 64 * 1024, 5000, "some progress");

    harness.sender.pause();
    expect(harness.sender.getSnapshot().status).toBe("paused");
    await waitFor(() => harness.receiver.getSnapshot().status === "paused");
    const bytesAtPause = harness.sender.getSnapshot().bytesTransferred;
    await new Promise((resolve) => setTimeout(resolve, 120));
    const bytesLater = harness.sender.getSnapshot().bytesTransferred;
    // Only already in-flight chunks may finish being acknowledged after pause.
    expect(bytesLater - bytesAtPause).toBeLessThanOrEqual(LIMITS.SEND_WINDOW_CHUNKS * chunkSize + 8 * chunkSize);

    harness.sender.resume();
    await waitFor(
      () => harness.sender.getSnapshot().status === "completed" && harness.receiver.getSnapshot().status === "completed",
      15000,
    );
    const blob = await harness.receiver.getFileBlob(harness.receiver.getSnapshot().files[0]!.fileId);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(data);
    harness.sender.dispose();
    harness.receiver.dispose();
  });

  it("resumes from receiver-verified ranges after a channel disconnect", async () => {
    const chunkSize = 16 * 1024;
    const harness = createHarness({ chunkSize, latencyMs: 2 });
    const data = new Uint8Array(700_000);
    for (let i = 0; i < data.length; i += 1) data[i] = (i * 7) % 256;
    const file = makeFile("resume.bin", data, "application/octet-stream");
    await harness.sender.start([file]);
    await waitFor(() => harness.receiver.getSnapshot().status === "incoming");
    await harness.receiver.acceptIncoming();
    await waitFor(() => harness.receiver.getSnapshot().bytesTransferred > 96 * 1024, 5000, "partial receive");

    harness.pair.disconnect();
    await waitFor(
      () => harness.sender.getSnapshot().status === "reconnecting" && harness.receiver.getSnapshot().status === "reconnecting",
    );
    const bytesBeforeReconnect = harness.receiver.getSnapshot().bytesTransferred;
    expect(bytesBeforeReconnect).toBeGreaterThan(0);
    expect(bytesBeforeReconnect).toBeLessThan(data.length);

    const nextPair = createChannelPair({ latencyMs: 2 });
    harness.sender.attachChannel(nextPair.a);
    harness.receiver.attachChannel(nextPair.b);
    await waitFor(
      () => harness.sender.getSnapshot().status === "completed" && harness.receiver.getSnapshot().status === "completed",
      15000,
      "resumed completion",
    );

    const blob = await harness.receiver.getFileBlob(harness.receiver.getSnapshot().files[0]!.fileId);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(data);
    harness.sender.dispose();
    harness.receiver.dispose();
  });

  it("recovers after the receiver page is refreshed (new engine, same store)", async () => {
    const chunkSize = 16 * 1024;
    const harness = createHarness({ chunkSize, latencyMs: 2 });
    const data = new Uint8Array(600_000);
    for (let i = 0; i < data.length; i += 1) data[i] = (i * 13) % 256;
    const file = makeFile("refresh.bin", data, "application/octet-stream");
    await harness.sender.start([file]);
    await waitFor(() => harness.receiver.getSnapshot().status === "incoming");
    await harness.receiver.acceptIncoming();
    await waitFor(() => harness.receiver.getSnapshot().bytesTransferred > 96 * 1024, 5000, "partial receive");

    harness.pair.disconnect();
    const oldReceiver = harness.receiver;
    oldReceiver.dispose();
    // Wait for any in-flight storage writes from the old engine to settle.
    await new Promise((resolve) => setTimeout(resolve, 30));

    const nextPair = createChannelPair({ latencyMs: 2 });
    const refreshedReceiver = new FileReceiver({ channel: nextPair.b, store: harness.store });
    harness.sender.attachChannel(nextPair.a);
    await waitFor(
      () => harness.sender.getSnapshot().status === "completed" && refreshedReceiver.getSnapshot().status === "completed",
      15000,
      "receiver refresh recovery",
    );
    expect(refreshedReceiver.getSnapshot().files[0]?.status).toBe("verified");
    const blob = await refreshedReceiver.getFileBlob(refreshedReceiver.getSnapshot().files[0]!.fileId);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(data);
    harness.sender.dispose();
    refreshedReceiver.dispose();
  });

  it("detects corruption, reports failure and succeeds after retry", async () => {
    let corrupt = true;
    let binaryFramesSeen = 0;
    const harness = createHarness({
      chunkSize: 16 * 1024,
      transformToReceiver: (data) => {
        if (typeof data === "string" || !corrupt) return data;
        binaryFramesSeen += 1;
        if (binaryFramesSeen !== 2) return data;
        const copy = data.slice(0);
        new Uint8Array(copy)[copy.byteLength - 1] ^= 0xff;
        return copy;
      },
    });
    const file = makeFile("integrity.bin", new Uint8Array(80_000).fill(7), "application/octet-stream");
    await harness.sender.start([file]);
    await waitFor(() => harness.receiver.getSnapshot().status === "incoming");
    await harness.receiver.acceptIncoming();
    await waitFor(
      () => harness.sender.getSnapshot().status === "failed" && harness.receiver.getSnapshot().status === "failed",
      8000,
      "integrity failure",
    );
    expect(harness.receiver.getSnapshot().files[0]?.status).toBe("failed");
    expect(harness.sender.getSnapshot().error).toMatch(/integrity/i);
    expect(harness.receiver.getSnapshot().canRetry).toBe(true);

    corrupt = false;
    const fileId = harness.receiver.getSnapshot().files[0]!.fileId;
    await harness.receiver.retryFile(fileId);
    await waitFor(
      () => harness.sender.getSnapshot().status === "completed" && harness.receiver.getSnapshot().status === "completed",
      15000,
      "retry completion",
    );
    const blob = await harness.receiver.getFileBlob(fileId);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array(80_000).fill(7));
    harness.sender.dispose();
    harness.receiver.dispose();
  });

  it("handles storage quota errors and allows retry after space is freed", async () => {
    class FlakyStore extends MemoryTransferStore {
      failSaves = true;
      override async saveChunk(transferId: string, fileId: string, index: number, chunk: Blob): Promise<void> {
        if (this.failSaves) throw new DOMException("Quota exceeded", "QuotaExceededError");
        return super.saveChunk(transferId, fileId, index, chunk);
      }
    }
    const store = new FlakyStore();
    const harness = createHarness({ store });
    const file = makeFile("quota.txt", "needs local storage");
    await harness.sender.start([file]);
    await waitFor(() => harness.receiver.getSnapshot().status === "incoming");
    await harness.receiver.acceptIncoming();
    await waitFor(
      () => harness.sender.getSnapshot().status === "failed" && harness.receiver.getSnapshot().status === "failed",
      8000,
      "quota failure",
    );
    expect(harness.receiver.getSnapshot().error).toMatch(/storage/i);
    expect(harness.sender.getSnapshot().error).toMatch(/storage/i);

    store.failSaves = false;
    await harness.receiver.retryFile(harness.receiver.getSnapshot().files[0]!.fileId);
    await waitFor(
      () => harness.sender.getSnapshot().status === "completed" && harness.receiver.getSnapshot().status === "completed",
      8000,
      "quota retry completion",
    );
    harness.sender.dispose();
    harness.receiver.dispose();
  });

  it("cancels an in-flight transfer and removes partial data", async () => {
    const harness = createHarness({ chunkSize: 16 * 1024, latencyMs: 3 });
    const file = makeFile("cancel.bin", new Uint8Array(1024 * 1024).fill(3), "application/octet-stream");
    await harness.sender.start([file]);
    await waitFor(() => harness.receiver.getSnapshot().status === "incoming");
    await harness.receiver.acceptIncoming();
    await waitFor(() => harness.receiver.getSnapshot().bytesTransferred > 64 * 1024, 5000, "partial receive");

    await harness.receiver.cancel();
    await waitFor(
      () => harness.sender.getSnapshot().status === "canceled" && harness.receiver.getSnapshot().status === "canceled",
      5000,
      "cancel propagation",
    );
    expect(await harness.store.listTransfers()).toHaveLength(0);
    expect(harness.store.chunkCount()).toBe(0);
    harness.sender.dispose();
    harness.receiver.dispose();
  });

  it("lets the sender retry a failed file via file-reset", async () => {
    let corrupt = true;
    const harness = createHarness({
      chunkSize: 16 * 1024,
      transformToReceiver: (data) => {
        if (typeof data === "string" || !corrupt) return data;
        const copy = data.slice(0);
        new Uint8Array(copy)[copy.byteLength - 1] ^= 0x55;
        return copy;
      },
    });
    const file = makeFile("sender-retry.bin", new Uint8Array(40_000).fill(9), "application/octet-stream");
    await harness.sender.start([file]);
    await waitFor(() => harness.receiver.getSnapshot().status === "incoming");
    await harness.receiver.acceptIncoming();
    await waitFor(() => harness.sender.getSnapshot().status === "failed", 8000, "failure");
    corrupt = false;
    const fileId = harness.sender.getSnapshot().files[0]!.fileId;
    harness.sender.retryFile(fileId);
    await waitFor(
      () => harness.sender.getSnapshot().status === "completed" && harness.receiver.getSnapshot().status === "completed",
      8000,
      "sender retry completion",
    );
    const blob = await harness.receiver.getFileBlob(fileId);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array(40_000).fill(9));
    harness.sender.dispose();
    harness.receiver.dispose();
  });

  it("clears stale partial data when a reloaded sender attaches a fresh engine", async () => {
    const chunkSize = 16 * 1024;
    const harness = createHarness({ chunkSize, latencyMs: 1 });
    const big = makeFile("interrupted.bin", new Uint8Array(300_000).fill(7), "application/octet-stream");
    await harness.sender.start([big]);
    await waitFor(() => harness.receiver.getSnapshot().status === "incoming");

    // Disconnect from a snapshot callback as soon as a partial amount has been
    // stored. Polling from the test can miss this window on slow runners: the
    // small in-memory transfer can otherwise finish and verify first, and
    // completed transfers are intentionally not cleared by session-reset.
    let interruptedAtPartial = false;
    const stopWatching = harness.receiver.on("snapshot", (snapshot) => {
      if (interruptedAtPartial || snapshot.bytesTransferred <= 64 * 1024) return;
      interruptedAtPartial = true;
      harness.pair.disconnect();
    });

    await harness.receiver.acceptIncoming();
    await waitFor(() => interruptedAtPartial, 5000, "partial receive");
    stopWatching();
    expect(await harness.store.listTransfers()).toHaveLength(1);

    // Simulate a sender page reload: the old channel dies and a fresh sender
    // engine without file handles reconnects to a fresh receiver engine.
    harness.sender.dispose();
    harness.receiver.dispose();
    await new Promise((resolve) => setTimeout(resolve, 30));

    const nextPair = createChannelPair({ latencyMs: 1 });
    const freshSender = new FileSender({ channel: nextPair.a, chunkSize });
    const freshReceiver = new FileReceiver({ channel: nextPair.b, store: harness.store });
    await waitFor(
      () => freshReceiver.getSnapshot().status === "idle" && /reloaded/i.test(freshReceiver.getSnapshot().error ?? ""),
      4000,
      "session reset",
    );
    expect(freshReceiver.getSnapshot().error).toMatch(/reloaded/i);
    expect(await harness.store.listTransfers()).toHaveLength(0);
    expect(harness.store.chunkCount()).toBe(0);

    // The sender can now start a brand new transfer over the same channel.
    const replacement = makeFile("fresh.txt", "fresh transfer after reload");
    await freshSender.start([replacement]);
    await waitFor(() => freshReceiver.getSnapshot().status === "incoming", 5000, "new incoming manifest");
    await freshReceiver.acceptIncoming();
    await waitFor(
      () => freshSender.getSnapshot().status === "completed" && freshReceiver.getSnapshot().status === "completed",
      8000,
      "transfer after reload",
    );
    const fileId = freshReceiver.getSnapshot().files[0]!.fileId;
    expect(await readBlobText(await freshReceiver.getFileBlob(fileId))).toBe("fresh transfer after reload");
    freshSender.dispose();
    freshReceiver.dispose();
  });

  it("validates untrusted manifests and ignores malformed frames", async () => {
    const harness = createHarness();
    const file = makeFile("bad.txt", "data");
    await harness.sender.start([file]);
    await waitFor(() => harness.receiver.getSnapshot().status === "incoming");
    const errors: string[] = [];
    harness.receiver.on("error", (event) => errors.push(event.code));
    // Inject an invalid frame and an invalid JSON control message directly.
    harness.pair.b.emit("message", { data: new Uint8Array([1, 2, 3]).buffer });
    harness.pair.b.emit("message", { data: "{not json" });
    harness.pair.b.emit("message", { data: JSON.stringify({ type: "manifest", protocolVersion: 1, transferId: "x" }) });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(errors).toContain("protocol");
    expect(harness.receiver.getSnapshot().status).toBe("incoming");
    await harness.receiver.rejectIncoming();
    harness.sender.dispose();
    harness.receiver.dispose();
  });
});

// Type-level check that the MemoryTransferStore satisfies the public interface.
const _storeCheck: TransferStore = new MemoryTransferStore();
void _storeCheck;
