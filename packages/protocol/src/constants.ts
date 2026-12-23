export const PROTOCOL_VERSION = 1 as const;

/** Hard limits shared by client and server. */
export const LIMITS = {
  /** Maximum peers in one session. FOSI Drop is intentionally 1:1. */
  MAX_SESSION_PEERS: 2,
  MAX_DISPLAY_NAME: 40,
  MAX_FILES_PER_TRANSFER: 500,
  MAX_FILE_SIZE: 4 * 1024 * 1024 * 1024 * 1024, // 4 TiB
  MAX_TOTAL_BYTES: 8 * 1024 * 1024 * 1024 * 1024, // 8 TiB
  MAX_FILENAME: 255,
  MAX_RELATIVE_PATH: 1024,
  MAX_MIME_LENGTH: 128,
  MAX_SDP_LENGTH: 24_000,
  MAX_CANDIDATE_LENGTH: 4_096,
  MAX_SIGNAL_JSON_BYTES: 20_000,
  MAX_TRANSFER_MESSAGE_BYTES: 128 * 1024,
  MIN_CHUNK_SIZE: 16 * 1024,
  MAX_CHUNK_SIZE: 256 * 1024,
  DEFAULT_CHUNK_SIZE: 64 * 1024,
  /** Receiver-side in-flight chunk window (also bounded by bufferedAmount). */
  SEND_WINDOW_CHUNKS: 12,
  /** DataChannel bufferedAmount high-water mark in bytes. */
  BUFFER_HIGH_WATER: 1024 * 1024,
  /** DataChannel bufferedAmountLowThreshold in bytes. */
  BUFFER_LOW_THRESHOLD: 256 * 1024,
  /** ACK batching on the receiver. */
  ACK_BATCH_SIZE: 8,
  ACK_BATCH_INTERVAL_MS: 40,
  MAX_RESUME_RANGES: 20_000,
} as const;

export const PAIRING_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const PAIRING_CODE_LENGTH = 6;
export const PAIRING_CODE_PATTERN = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
