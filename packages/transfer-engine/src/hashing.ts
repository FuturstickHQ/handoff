import { sha256 } from "@noble/hashes/sha2.js";

const HASH_READ_SIZE = 1024 * 1024;

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

export interface HashBlobOptions {
  signal?: AbortSignal;
  onProgress?: (bytesHashed: number) => void;
  /** Override read size, mainly for tests. Bounded to <= 1 MiB. */
  readSize?: number;
}

/** Incremental SHA-256 over a Blob using bounded slices. */
export async function sha256Blob(blob: Blob, options: HashBlobOptions = {}): Promise<string> {
  const hasher = sha256.create();
  const readSize = Math.min(Math.max(options.readSize ?? HASH_READ_SIZE, 1024), HASH_READ_SIZE);
  let offset = 0;
  while (offset < blob.size) {
    if (options.signal?.aborted) throw new DOMException("Hashing aborted", "AbortError");
    const end = Math.min(offset + readSize, blob.size);
    const buffer = await blob.slice(offset, end).arrayBuffer();
    hasher.update(new Uint8Array(buffer));
    offset = end;
    options.onProgress?.(offset);
  }
  return bytesToHex(hasher.digest());
}

export class IncrementalSha256 {
  private readonly hasher = sha256.create();

  update(data: Uint8Array): void {
    this.hasher.update(data);
  }

  digestHex(): string {
    return bytesToHex(this.hasher.digest());
  }
}

export async function sha256Text(text: string): Promise<string> {
  return bytesToHex(sha256(new TextEncoder().encode(text)));
}
