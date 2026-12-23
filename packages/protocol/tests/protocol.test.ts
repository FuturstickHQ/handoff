import { describe, expect, it } from "vitest";
import {
  LIMITS,
  buildPairingUrl,
  chunkCountForSize,
  decodeChunkFrame,
  encodeChunkFrame,
  expectedChunkLength,
  formatPairingCode,
  indexesToRanges,
  isValidPairingCode,
  normalizePairingCode,
  parsePairingQr,
  parseTransferControl,
  rangesToIndexSet,
  sessionCreateSchema,
  sessionJoinSchema,
  signalMessageSchema,
  transferManifestSchema,
} from "../src/index.js";

const TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
const TRANSFER_ID = "11111111-1111-4111-8111-111111111111";
const FILE_ID = "22222222-2222-4222-8222-222222222222";

describe("pairing helpers", () => {
  it("normalizes and formats manual pairing codes", () => {
    expect(normalizePairingCode(" ab-c d!e ")).toBe("ABCDE");
    expect(formatPairingCode("abc234")).toBe("ABC-234");
    expect(isValidPairingCode("ABC-234")).toBe(true);
    expect(isValidPairingCode("ABC-23")).toBe(false);
    expect(isValidPairingCode("ABC-23O")).toBe(false); // ambiguous characters are not issued
  });

  it("builds and parses a QR pairing URL with the token in the fragment", () => {
    const url = buildPairingUrl("https://drop.example.com/", TOKEN);
    expect(url).toBe(`https://drop.example.com/#/join?t=${TOKEN}`);
    expect(url.split("#")[0]).not.toContain(TOKEN);
    expect(parsePairingQr(url)).toEqual({ kind: "token", value: TOKEN });
    expect(parsePairingQr("ABC-234")).toEqual({ kind: "code", value: "ABC234" });
  });

  it("rejects unrelated or malformed QR contents", () => {
    expect(parsePairingQr("https://example.com/")).toBeNull();
    expect(parsePairingQr("https://example.com/#/join?t=short")).toBeNull();
    expect(parsePairingQr("javascript:alert(1)")).toBeNull();
    expect(parsePairingQr("")).toBeNull();
    expect(parsePairingQr("not a pairing code")).toBeNull();
  });
});

describe("signaling schemas", () => {
  it("accepts valid create/join payloads and strips nothing unexpected", () => {
    const create = sessionCreateSchema.safeParse({
      displayName: "  Ayesha's Phone  ",
      intent: "send",
      device: { browser: "Chrome", os: "Android", deviceType: "mobile" },
    });
    expect(create.success).toBe(true);
    if (create.success) expect(create.data.displayName).toBe("Ayesha's Phone");

    expect(
      sessionJoinSchema.safeParse({
        credential: { kind: "code", value: "ABC234" },
        displayName: "Laptop",
      }).success,
    ).toBe(true);
    expect(
      sessionJoinSchema.safeParse({
        credential: { kind: "token", value: TOKEN },
        displayName: "Laptop",
      }).success,
    ).toBe(true);
  });

  it("rejects invalid payloads and oversized input", () => {
    expect(sessionCreateSchema.safeParse({ displayName: "", intent: "send" }).success).toBe(false);
    expect(sessionCreateSchema.safeParse({ displayName: "A", intent: "steal" }).success).toBe(false);
    expect(
      sessionCreateSchema.safeParse({ displayName: "A", intent: "send", extra: "field" }).success,
    ).toBe(false);
    expect(sessionCreateSchema.safeParse({ displayName: "x".repeat(41), intent: "send" }).success).toBe(false);
    expect(sessionCreateSchema.safeParse({ displayName: "bad\u0000name", intent: "send" }).success).toBe(false);
    expect(
      sessionJoinSchema.safeParse({ credential: { kind: "token", value: "tiny" }, displayName: "A" }).success,
    ).toBe(false);
    expect(
      sessionJoinSchema.safeParse({ credential: { kind: "code", value: "ABC" }, displayName: "A" }).success,
    ).toBe(false);
  });

  it("validates signaling messages", () => {
    expect(signalMessageSchema.safeParse({ type: "offer", sdp: "v=0", generation: 1 }).success).toBe(true);
    expect(signalMessageSchema.safeParse({ type: "offer", sdp: "", generation: 1 }).success).toBe(false);
    expect(
      signalMessageSchema.safeParse({ type: "offer", sdp: "x".repeat(LIMITS.MAX_SDP_LENGTH + 1), generation: 1 })
        .success,
    ).toBe(false);
    expect(
      signalMessageSchema.safeParse({
        type: "candidate",
        generation: 2,
        candidate: { candidate: "candidate:1 1 udp 1 192.0.2.1 5000 typ host", sdpMid: "0", sdpMLineIndex: 0 },
      }).success,
    ).toBe(true);
  });
});

describe("transfer protocol", () => {
  const validManifest = {
    type: "manifest" as const,
    protocolVersion: 1 as const,
    transferId: TRANSFER_ID,
    files: [
      {
        fileId: FILE_ID,
        name: "photo.jpg",
        size: 10,
        mime: "image/jpeg",
        lastModified: 1,
        sha256: "a".repeat(64),
      },
    ],
    totalBytes: 10,
    chunkSize: 16 * 1024,
  };

  it("validates manifests and rejects malformed metadata", () => {
    expect(transferManifestSchema.safeParse(validManifest).success).toBe(true);
    expect(
      transferManifestSchema.safeParse({ ...validManifest, files: [{ ...validManifest.files[0], name: "bad\nname" }] })
        .success,
    ).toBe(false);
    expect(
      transferManifestSchema.safeParse({ ...validManifest, files: [{ ...validManifest.files[0], sha256: "zz" }] })
        .success,
    ).toBe(false);
    expect(transferManifestSchema.safeParse({ ...validManifest, chunkSize: 10 }).success).toBe(false);
    expect(transferManifestSchema.safeParse({ ...validManifest, files: [] }).success).toBe(false);
    expect(parseTransferControl("not json")).toBeNull();
    expect(parseTransferControl(JSON.stringify({ ...validManifest, extra: true }))).toBeNull();
    expect(parseTransferControl(JSON.stringify(validManifest))?.type).toBe("manifest");
    expect(parseTransferControl(JSON.stringify({ type: "session-reset" }))?.type).toBe("session-reset");
    expect(parseTransferControl(JSON.stringify({ type: "session-reset", extra: 1 }))).toBeNull();
  });

  it("computes chunk counts and expected lengths", () => {
    expect(chunkCountForSize(0, 100)).toBe(0);
    expect(chunkCountForSize(100, 100)).toBe(1);
    expect(chunkCountForSize(101, 100)).toBe(2);
    expect(expectedChunkLength(250, 100, 0, 3)).toBe(100);
    expect(expectedChunkLength(250, 100, 2, 3)).toBe(50);
    expect(expectedChunkLength(250, 100, 3, 3)).toBe(-1);
  });

  it("round-trips chunk frames and rejects tampered frames", () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5]).buffer;
    const frame = encodeChunkFrame({ t: TRANSFER_ID, f: FILE_ID, i: 7 }, payload);
    const decoded = decodeChunkFrame(frame);
    expect(decoded?.header).toEqual({ t: TRANSFER_ID, f: FILE_ID, i: 7 });
    expect(Array.from(decoded?.payload ?? [])).toEqual([1, 2, 3, 4, 5]);

    const wrongType = frame.slice(0);
    new Uint8Array(wrongType)[0] = 2;
    expect(decodeChunkFrame(wrongType)).toBeNull();
    expect(decodeChunkFrame(frame.slice(0, 4))).toBeNull();
    expect(decodeChunkFrame(new ArrayBuffer(0))).toBeNull();

    // Corrupt the header length so it points outside the buffer.
    const badLength = frame.slice(0);
    new DataView(badLength).setUint16(1, 65_000, false);
    expect(decodeChunkFrame(badLength)).toBeNull();
  });

  it("converts chunk indexes to ranges and back", () => {
    const ranges = indexesToRanges([0, 1, 2, 4, 5, 8]);
    expect(ranges).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 5 },
      { start: 8, end: 8 },
    ]);
    expect([...rangesToIndexSet(ranges, 10)].sort((a, b) => a - b)).toEqual([0, 1, 2, 4, 5, 8]);
    expect([...rangesToIndexSet([{ start: 0, end: 99 }], 3)]).toEqual([0, 1, 2]);
  });
});
