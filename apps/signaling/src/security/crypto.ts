import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { PAIRING_CODE_ALPHABET, PAIRING_CODE_LENGTH } from "@fosi-drop/protocol";
import type { TurnConfig } from "../config.js";

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function randomPairingCode(): string {
  let code = "";
  for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
    code += PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)]!;
  }
  return code;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** High-entropy secrets (QR token, peer tokens) are stored as SHA-256 digests. */
export function hashSecret(secret: string): string {
  return sha256Hex(secret);
}

/**
 * Low-entropy manual codes are salted and hashed. Online guessing is further
 * constrained by per-IP and per-socket rate limits plus the short TTL.
 */
export function hashPairingCode(code: string, salt: string): string {
  return sha256Hex(`${salt}:${code}`);
}

export function safeEqualHex(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/**
 * Builds ICE servers for the browser. With TURN_SECRET configured, issues
 * coturn REST API short-lived credentials so long-lived TURN secrets never
 * reach clients.
 */
export function buildIceServers(
  stunServers: string[],
  turn: TurnConfig | null,
  nowMs: number = Date.now(),
): { iceServers: IceServer[]; turnEnabled: boolean; turnTtlSeconds: number | null } {
  const iceServers: IceServer[] = [];
  if (stunServers.length > 0) iceServers.push({ urls: stunServers });
  if (!turn) return { iceServers, turnEnabled: false, turnTtlSeconds: null };

  if (turn.secret) {
    const expiry = Math.floor(nowMs / 1000) + turn.ttlSeconds;
    const username = `${expiry}:fosi-drop`;
    const credential = createHmac("sha1", turn.secret).update(username).digest("base64");
    iceServers.push({ urls: turn.urls, username, credential });
    return { iceServers, turnEnabled: true, turnTtlSeconds: turn.ttlSeconds };
  }

  iceServers.push({ urls: turn.urls, username: turn.username, credential: turn.credential });
  return { iceServers, turnEnabled: true, turnTtlSeconds: null };
}
