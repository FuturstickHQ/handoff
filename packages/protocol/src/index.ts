import { z } from "zod";
import {
  LIMITS,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  PAIRING_CODE_PATTERN,
} from "./constants.js";

export * from "./constants.js";

/* ─────────────────────────── Pairing helpers ─────────────────────────── */

export function normalizePairingCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, PAIRING_CODE_LENGTH + 4);
}

export function isValidPairingCode(input: string): boolean {
  return PAIRING_CODE_PATTERN.test(normalizePairingCode(input));
}

export function formatPairingCode(code: string): string {
  const normalized = normalizePairingCode(code);
  if (normalized.length <= 3) return normalized;
  return `${normalized.slice(0, 3)}-${normalized.slice(3)}`;
}

/**
 * Builds the URL encoded into the pairing QR code.
 * The pairing token lives in the URL fragment, which browsers never send to
 * the web server, so it cannot leak into server access logs or Referer headers.
 */
export function buildPairingUrl(webOrigin: string, token: string): string {
  const base = webOrigin.replace(/\/+$/, "");
  return `${base}/#/join?t=${encodeURIComponent(token)}`;
}

/**
 * Extracts a pairing credential from scanned QR text.
 * Only FOSI Drop pairing URLs are accepted. Returns null for anything else.
 */
export function parsePairingQr(
  text: string,
): { kind: "token"; value: string } | { kind: "code"; value: string } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  // Allow a QR that contains only a pairing code (for hand-made / test QRs).
  if (isValidPairingCode(trimmed) && !trimmed.includes("://")) {
    return { kind: "code", value: normalizePairingCode(trimmed) };
  }

  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    // HashRouter style: /#/join?t=<token>
    const hash = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
    const [hashPath, hashQuery = ""] = hash.split("?");
    if (hashPath === "/join" || hashPath === "join") {
      const token = new URLSearchParams(hashQuery).get("t");
      if (token && token.length >= 20 && token.length <= 200) {
        return { kind: "token", value: token };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function randomPairingCode(randomInt: (max: number) => number): string {
  let code = "";
  for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
    code += PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)] ?? "A";
  }
  return code;
}

/* ─────────────────────────── Shared schemas ─────────────────────────── */

export const deviceInfoSchema = z
  .object({
    browser: z.string().max(48).optional(),
    os: z.string().max(48).optional(),
    deviceType: z.enum(["mobile", "tablet", "desktop", "unknown"]).optional(),
  })
  .strict();

export type DeviceInfo = z.infer<typeof deviceInfoSchema>;

// eslint-disable-next-line no-control-regex -- control characters must be rejected in names
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export const displayNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(LIMITS.MAX_DISPLAY_NAME)
  .refine((value) => !CONTROL_CHARS.test(value), "Display name contains control characters");

export const sessionIntentSchema = z.enum(["send", "receive"]);
export type SessionIntent = z.infer<typeof sessionIntentSchema>;

export const peerRoleSchema = z.enum(["sender", "receiver"]);
export type PeerRole = z.infer<typeof peerRoleSchema>;

export const sessionStatusSchema = z.enum(["waiting", "pending", "paired"]);
export type SessionStatus = z.infer<typeof sessionStatusSchema>;

export const peerSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  device: deviceInfoSchema,
  role: peerRoleSchema,
  connected: z.boolean(),
  confirmed: z.boolean(),
  isHost: z.boolean(),
});
export type PublicPeer = z.infer<typeof peerSchema>;

export const sessionSnapshotSchema = z.object({
  id: z.string(),
  intent: sessionIntentSchema,
  status: sessionStatusSchema,
  createdAt: z.number(),
  expiresAt: z.number(),
  pairedAt: z.number().nullable(),
  hostPeerId: z.string(),
  selfPeerId: z.string(),
  peers: z.array(peerSchema),
});
export type SessionSnapshot = z.infer<typeof sessionSnapshotSchema>;

export const sessionErrorCodeSchema = z.enum([
  "INVALID_PAYLOAD",
  "RATE_LIMITED",
  "SESSION_NOT_FOUND",
  "SESSION_EXPIRED",
  "SESSION_FULL",
  "DUPLICATE_JOIN",
  "INVALID_CREDENTIAL",
  "NOT_AUTHORIZED",
  "NOT_PAIRED",
  "INVALID_STATE",
  "PEER_NOT_FOUND",
  "PEER_OFFLINE",
  "SIGNAL_TOO_LARGE",
  "CONNECTION_LIMIT",
  "SERVER_BUSY",
  "INTERNAL_ERROR",
]);
export type SessionErrorCode = z.infer<typeof sessionErrorCodeSchema>;

export interface SessionError {
  code: SessionErrorCode;
  message: string;
}

export type Ack<T> = { ok: true; data: T } | { ok: false; error: SessionError };

/* ─────────────────────────── Client → Server events ─────────────────────────── */

export const sessionCreateSchema = z
  .object({
    displayName: displayNameSchema,
    device: deviceInfoSchema.optional().default({}),
    intent: sessionIntentSchema,
  })
  .strict();
export type SessionCreatePayload = z.infer<typeof sessionCreateSchema>;

export const pairingCredentialSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("token"), value: z.string().min(20).max(200) }).strict(),
  z.object({ kind: z.literal("code"), value: z.string().min(6).max(16) }).strict(),
]);

export const sessionJoinSchema = z
  .object({
    credential: pairingCredentialSchema,
    displayName: displayNameSchema,
    device: deviceInfoSchema.optional().default({}),
  })
  .strict();
export type SessionJoinPayload = z.infer<typeof sessionJoinSchema>;

export const sessionResumeSchema = z
  .object({
    sessionId: z.string().min(8).max(64),
    peerId: z.string().min(8).max(64),
    peerToken: z.string().min(20).max(200),
  })
  .strict();
export type SessionResumePayload = z.infer<typeof sessionResumeSchema>;

export const sessionDecisionSchema = z
  .object({
    sessionId: z.string().min(8).max(64),
    peerId: z.string().min(8).max(64),
    decision: z.enum(["approve", "reject"]),
  })
  .strict();
export type SessionDecisionPayload = z.infer<typeof sessionDecisionSchema>;

export const sessionLeaveSchema = z
  .object({ sessionId: z.string().min(8).max(64) })
  .strict();

export const iceCandidateSchema = z
  .object({
    candidate: z.string().max(LIMITS.MAX_CANDIDATE_LENGTH),
    sdpMid: z.string().max(64).nullable().optional(),
    sdpMLineIndex: z.number().int().min(0).max(64).nullable().optional(),
    usernameFragment: z.string().max(256).nullable().optional(),
  })
  .strict();

export const signalMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("offer"),
      sdp: z.string().min(1).max(LIMITS.MAX_SDP_LENGTH),
      generation: z.number().int().min(1).max(1_000_000),
    })
    .strict(),
  z
    .object({
      type: z.literal("answer"),
      sdp: z.string().min(1).max(LIMITS.MAX_SDP_LENGTH),
      generation: z.number().int().min(1).max(1_000_000),
    })
    .strict(),
  z
    .object({
      type: z.literal("candidate"),
      candidate: iceCandidateSchema,
      generation: z.number().int().min(1).max(1_000_000),
    })
    .strict(),
]);
export type SignalMessage = z.infer<typeof signalMessageSchema>;

export const signalRelaySchema = z
  .object({
    sessionId: z.string().min(8).max(64),
    signal: signalMessageSchema,
  })
  .strict();
export type SignalRelayPayload = z.infer<typeof signalRelaySchema>;

/* ─────────────────────────── Server → Client payloads ─────────────────────────── */

export interface SessionCreated {
  session: SessionSnapshot;
  peerId: string;
  peerToken: string;
  pairing: {
    /** Short-lived token embedded in the QR fragment. Never log this. */
    token: string;
    /** Short-lived manual pairing code. Never log this. */
    code: string;
    expiresAt: number;
  };
}

export interface SessionJoined {
  session: SessionSnapshot;
  peerId: string;
  peerToken: string;
}

export type SessionResumed = SessionJoined;

export interface ClientToServerEvents {
  "session:create": (payload: unknown, ack: (res: Ack<SessionCreated>) => void) => void;
  "session:join": (payload: unknown, ack: (res: Ack<SessionJoined>) => void) => void;
  "session:resume": (payload: unknown, ack: (res: Ack<SessionResumed>) => void) => void;
  "session:decision": (payload: unknown, ack: (res: Ack<SessionSnapshot>) => void) => void;
  "session:leave": (payload: unknown, ack: (res: Ack<{ left: true }>) => void) => void;
  "signal:relay": (payload: unknown, ack: (res: Ack<{ relayed: true }>) => void) => void;
}

export interface ServerToClientEvents {
  "session:peer-joined": (data: { session: SessionSnapshot }) => void;
  "session:peer-left": (data: { session: SessionSnapshot; peerId: string }) => void;
  "session:peer-offline": (data: { peerId: string }) => void;
  "session:peer-reconnected": (data: { session: SessionSnapshot; peerId: string }) => void;
  "session:paired": (data: { session: SessionSnapshot }) => void;
  "session:rejected": (data: { session: SessionSnapshot; peerId: string }) => void;
  "session:expired": (data: { sessionId: string; reason: "expired" | "ended" }) => void;
  "signal:relayed": (data: { fromPeerId: string; signal: SignalMessage }) => void;
}

/* ─────────────────────────── Transfer wire protocol ─────────────────────────── */

export const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const uuidSchema = z.string().regex(UUID_PATTERN, "Invalid identifier");
const transferIdSchema = z.string().regex(UUID_PATTERN, "Invalid transfer id");
const chunkIndexSchema = z.number().int().min(0).max(100_000_000);
const transferRef = { transferId: transferIdSchema } as const;

export const manifestFileSchema = z
  .object({
    fileId: uuidSchema,
    name: z
      .string()
      .min(1)
      .max(LIMITS.MAX_FILENAME)
      .refine((value) => !CONTROL_CHARS.test(value), "File name contains control characters"),
    relativePath: z
      .string()
      .min(1)
      .max(LIMITS.MAX_RELATIVE_PATH)
      .refine((value) => !CONTROL_CHARS.test(value), "Path contains control characters")
      .optional(),
    size: z.number().int().min(0).max(LIMITS.MAX_FILE_SIZE),
    mime: z.string().max(LIMITS.MAX_MIME_LENGTH),
    lastModified: z.number().int().min(0).max(8_640_000_000_000_000),
    sha256: z.string().regex(SHA256_HEX_PATTERN),
  })
  .strict();
export type ManifestFile = z.infer<typeof manifestFileSchema>;

export const transferManifestSchema = z
  .object({
    type: z.literal("manifest"),
    protocolVersion: z.literal(1),
    ...transferRef,
    files: z.array(manifestFileSchema).min(1).max(LIMITS.MAX_FILES_PER_TRANSFER),
    totalBytes: z.number().int().min(0).max(LIMITS.MAX_TOTAL_BYTES),
    chunkSize: z.number().int().min(LIMITS.MIN_CHUNK_SIZE).max(LIMITS.MAX_CHUNK_SIZE),
  })
  .strict();
export type TransferManifest = z.infer<typeof transferManifestSchema>;

export const chunkRangeSchema = z
  .object({
    start: chunkIndexSchema,
    end: chunkIndexSchema,
  })
  .strict();
export type ChunkRange = z.infer<typeof chunkRangeSchema>;

export const manifestAcceptSchema = z
  .object({
    type: z.literal("manifest-accept"),
    ...transferRef,
    received: z
      .array(
        z
          .object({
            fileId: uuidSchema,
            ranges: z.array(chunkRangeSchema).max(LIMITS.MAX_RESUME_RANGES),
          })
          .strict(),
      )
      .max(LIMITS.MAX_FILES_PER_TRANSFER),
  })
  .strict();

export const manifestRejectSchema = z
  .object({
    type: z.literal("manifest-reject"),
    ...transferRef,
    reason: z.string().max(200).optional(),
  })
  .strict();

export const chunkAckSchema = z
  .object({
    type: z.literal("chunk-ack"),
    ...transferRef,
    fileId: uuidSchema,
    indexes: z.array(chunkIndexSchema).min(1).max(256),
  })
  .strict();

export const fileVerifiedSchema = z
  .object({ type: z.literal("file-verified"), ...transferRef, fileId: uuidSchema })
  .strict();

export const fileFailedSchema = z
  .object({
    type: z.literal("file-failed"),
    ...transferRef,
    fileId: uuidSchema,
    reason: z.enum(["integrity", "storage", "invalid", "unknown"]),
    message: z.string().max(200).optional(),
  })
  .strict();

export const retryFileSchema = z
  .object({ type: z.literal("retry-file"), ...transferRef, fileId: uuidSchema })
  .strict();

export const fileResetSchema = z
  .object({ type: z.literal("file-reset"), ...transferRef, fileId: uuidSchema })
  .strict();

export const transferPauseSchema = z.object({ type: z.literal("transfer-pause"), ...transferRef }).strict();
export const transferResumeSchema = z.object({ type: z.literal("transfer-resume"), ...transferRef }).strict();

export const transferCancelSchema = z
  .object({
    type: z.literal("transfer-cancel"),
    ...transferRef,
    reason: z.enum(["user", "sender-left", "receiver-left", "session-ended", "error"]).optional(),
  })
  .strict();

export const transferCompleteSchema = z
  .object({
    type: z.literal("transfer-complete"),
    ...transferRef,
    failedFileIds: z.array(uuidSchema).max(LIMITS.MAX_FILES_PER_TRANSFER),
  })
  .strict();

export const transferErrorSchema = z
  .object({
    type: z.literal("transfer-error"),
    ...transferRef,
    code: z.enum(["storage", "protocol", "unknown"]),
    message: z.string().max(200).optional(),
  })
  .strict();

/**
 * Sent by a sender that has no transfer state yet (for example after its page
 * was reloaded). It tells the receiver to discard any interrupted, unsaved
 * transfer it may still hold from the previous sender page.
 */
export const sessionResetSchema = z.object({ type: z.literal("session-reset") }).strict();

export const senderControlSchema = z.discriminatedUnion("type", [
  transferManifestSchema,
  fileResetSchema,
  transferPauseSchema,
  transferResumeSchema,
  transferCancelSchema,
  sessionResetSchema,
]);

export const receiverControlSchema = z.discriminatedUnion("type", [
  manifestAcceptSchema,
  manifestRejectSchema,
  chunkAckSchema,
  fileVerifiedSchema,
  fileFailedSchema,
  retryFileSchema,
  transferPauseSchema,
  transferResumeSchema,
  transferCancelSchema,
  transferCompleteSchema,
  transferErrorSchema,
]);

export const transferControlSchema = z.discriminatedUnion("type", [
  transferManifestSchema,
  manifestAcceptSchema,
  manifestRejectSchema,
  chunkAckSchema,
  fileVerifiedSchema,
  fileFailedSchema,
  retryFileSchema,
  fileResetSchema,
  transferPauseSchema,
  transferResumeSchema,
  transferCancelSchema,
  transferCompleteSchema,
  transferErrorSchema,
  sessionResetSchema,
]);

export type TransferControlMessage = z.infer<typeof transferControlSchema>;
export type SenderControlMessage = Extract<
  TransferControlMessage,
  { type: "manifest" | "file-reset" | "transfer-pause" | "transfer-resume" | "transfer-cancel" | "session-reset" }
>;
export type ReceiverControlMessage = Extract<
  TransferControlMessage,
  {
    type:
      | "manifest-accept"
      | "manifest-reject"
      | "chunk-ack"
      | "file-verified"
      | "file-failed"
      | "retry-file"
      | "transfer-pause"
      | "transfer-resume"
      | "transfer-cancel"
      | "transfer-complete"
      | "transfer-error";
  }
>;

/** Parses untrusted DataChannel text. Returns null when invalid. */
export function parseTransferControl(text: string): TransferControlMessage | null {
  if (text.length > LIMITS.MAX_TRANSFER_MESSAGE_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = transferControlSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/* ─────────────────────────── Chunk framing ─────────────────────────── */

const CHUNK_FRAME_TYPE = 1;
const CHUNK_HEADER_OFFSET = 3;

export interface ChunkFrameHeader {
  t: string; // transferId
  f: string; // fileId
  i: number; // chunk index
}

export interface DecodedChunkFrame {
  header: ChunkFrameHeader;
  payload: Uint8Array;
}

/**
 * Binary frame layout:
 *   [0]      frame type (1 = chunk)
 *   [1..2]   uint16 big-endian JSON header length
 *   [3..]    UTF-8 JSON header { t, f, i }
 *   [..]     raw chunk bytes
 */
export function encodeChunkFrame(header: ChunkFrameHeader, payload: ArrayBuffer): ArrayBuffer {
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  if (headerBytes.byteLength > 65_535) throw new Error("Chunk frame header too large");
  const out = new Uint8Array(CHUNK_HEADER_OFFSET + headerBytes.byteLength + payload.byteLength);
  out[0] = CHUNK_FRAME_TYPE;
  new DataView(out.buffer).setUint16(1, headerBytes.byteLength, false);
  out.set(headerBytes, CHUNK_HEADER_OFFSET);
  out.set(new Uint8Array(payload), CHUNK_HEADER_OFFSET + headerBytes.byteLength);
  return out.buffer;
}

export function decodeChunkFrame(buffer: ArrayBuffer): DecodedChunkFrame | null {
  if (buffer.byteLength < CHUNK_HEADER_OFFSET) return null;
  const bytes = new Uint8Array(buffer);
  if (bytes[0] !== CHUNK_FRAME_TYPE) return null;
  const headerLength = new DataView(buffer).getUint16(1, false);
  if (headerLength < 2 || headerLength > 4096) return null;
  const payloadOffset = CHUNK_HEADER_OFFSET + headerLength;
  if (payloadOffset > buffer.byteLength) return null;
  try {
    const raw: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(3, payloadOffset)));
    if (typeof raw !== "object" || raw === null) return null;
    const candidate = raw as Record<string, unknown>;
    if (
      typeof candidate.t !== "string" ||
      typeof candidate.f !== "string" ||
      typeof candidate.i !== "number" ||
      !Number.isInteger(candidate.i) ||
      candidate.i < 0 ||
      !UUID_PATTERN.test(candidate.t) ||
      !UUID_PATTERN.test(candidate.f)
    ) {
      return null;
    }
    return {
      header: { t: candidate.t, f: candidate.f, i: candidate.i },
      payload: bytes.subarray(payloadOffset),
    };
  } catch {
    return null;
  }
}

/* ─────────────────────────── Chunk math helpers ─────────────────────────── */

export function chunkCountForSize(size: number, chunkSize: number): number {
  if (size <= 0) return 0;
  return Math.ceil(size / chunkSize);
}

export function expectedChunkLength(
  fileSize: number,
  chunkSize: number,
  chunkIndex: number,
  chunkCount: number,
): number {
  if (chunkIndex < 0 || chunkIndex >= chunkCount) return -1;
  if (chunkIndex === chunkCount - 1) {
    const remainder = fileSize % chunkSize;
    return remainder === 0 ? chunkSize : remainder;
  }
  return chunkSize;
}

/** Converts sorted, unique chunk indexes into inclusive ranges. */
export function indexesToRanges(sortedIndexes: number[]): ChunkRange[] {
  const ranges: ChunkRange[] = [];
  let start = -1;
  let prev = -1;
  for (const index of sortedIndexes) {
    if (index === prev) continue;
    if (start === -1) {
      start = index;
      prev = index;
      continue;
    }
    if (index === prev + 1) {
      prev = index;
      continue;
    }
    ranges.push({ start, end: prev });
    start = index;
    prev = index;
  }
  if (start !== -1) ranges.push({ start, end: prev });
  return ranges;
}

export function rangesToIndexSet(ranges: ChunkRange[], chunkCount: number): Set<number> {
  const set = new Set<number>();
  for (const range of ranges) {
    if (range.start > range.end) continue;
    const start = Math.max(0, range.start);
    const end = Math.min(chunkCount - 1, range.end);
    for (let i = start; i <= end; i += 1) set.add(i);
  }
  return set;
}
