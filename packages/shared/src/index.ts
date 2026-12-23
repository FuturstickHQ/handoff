/* ─────────────────────────── Formatting ─────────────────────────── */

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

export function formatBytes(bytes: number, precision = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), BYTE_UNITS.length - 1);
  const value = bytes / 1024 ** exponent;
  const digits = exponent === 0 ? 0 : value >= 100 ? 0 : precision;
  return `${value.toFixed(digits)} ${BYTE_UNITS[exponent]}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "—";
  return `${formatBytes(bytesPerSecond)}/s`;
}

/** Returns null when ETA cannot be estimated honestly. */
export function formatEta(remainingBytes: number, bytesPerSecond: number): string | null {
  if (!Number.isFinite(remainingBytes) || remainingBytes <= 0) return "0s";
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return null;
  const seconds = Math.ceil(remainingBytes / bytesPerSecond);
  if (seconds < 1) return "<1s";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) {
    const minutes = Math.floor(seconds / 60);
    const rem = seconds % 60;
    return `${minutes}m ${rem.toString().padStart(2, "0")}s`;
  }
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours}h ${minutes.toString().padStart(2, "0")}m`;
}

export function formatCountdown(msRemaining: number): string {
  const totalSeconds = Math.max(0, Math.ceil(msRemaining / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function formatClockTime(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(
      timestamp,
    );
  } catch {
    return new Date(timestamp).toISOString().slice(11, 16);
  }
}

export function percentOf(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) {
    return total === 0 && part === 0 ? 100 : 0;
  }
  return Math.max(0, Math.min(100, (part / total) * 100));
}

/* ─────────────────────────── File names ─────────────────────────── */

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;

/**
 * Produces a safe single-segment file name for saving.
 * This is a defensive measure only; it never makes a file "safe to execute".
 */
export function sanitizeFileName(input: string, fallback = "file"): string {
  let name = input
    .normalize("NFC")
    .replace(UNSAFE_NAME_CHARS, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
  if (!name || name === "." || name === "..") name = fallback;
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`;
  if (name.length > 180) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    name = `${name.slice(0, 180 - ext.length)}${ext}`;
  }
  return name || fallback;
}

/**
 * Sanitizes an optional relative path from folder selection.
 * Strips traversal segments and unsafe characters. Returns undefined if unusable.
 */
export function sanitizeRelativePath(input: string | undefined, fallbackName: string): string | undefined {
  if (!input) return undefined;
  const segments = input
    .normalize("NFC")
    .split(/[\\/]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== "." && segment !== "..")
    .map((segment) => sanitizeFileName(segment, "file"));
  if (segments.length === 0) return undefined;
  const joined = segments.join("/");
  if (joined === fallbackName) return undefined;
  return joined.slice(0, 1024);
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** Case-insensitive unique name generation: "a.txt" → "a (1).txt". */
export function uniqueFileName(originalName: string, usedNames: Iterable<string>): string {
  const used = new Set<string>();
  for (const name of usedNames) used.add(name.toLowerCase());
  const safe = sanitizeFileName(originalName);
  if (!used.has(safe.toLowerCase())) return safe;

  const dot = safe.lastIndexOf(".");
  const hasExt = dot > 0;
  const stem = hasExt ? safe.slice(0, dot) : safe;
  const ext = hasExt ? safe.slice(dot) : "";
  for (let counter = 1; counter < 100_000; counter += 1) {
    const candidate = `${stem} (${counter})${ext}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem}-${Date.now()}${ext}`;
}

/* ─────────────────────────── Device info ─────────────────────────── */

export interface CoarseDeviceInfo {
  browser?: string;
  os?: string;
  deviceType: "mobile" | "tablet" | "desktop" | "unknown";
}

/**
 * Coarse browser/OS labels shown to the paired peer.
 * Intentionally does not build a fingerprint or persist identifiers.
 */
export function detectCoarseDevice(userAgent: string, maxTouchPoints = 0): CoarseDeviceInfo {
  const ua = userAgent;
  let browser: string | undefined;
  if (/Edg\//.test(ua)) browser = "Edge";
  else if (/OPR\//.test(ua)) browser = "Opera";
  else if (/Firefox\//.test(ua)) browser = "Firefox";
  else if (/SamsungBrowser\//.test(ua)) browser = "Samsung Internet";
  else if (/Chrome\//.test(ua)) browser = "Chrome";
  else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = "Safari";
  else if (/curl\//i.test(ua)) browser = "curl";
  else browser = "Browser";

  let os: string | undefined;
  if (/Android/i.test(ua)) os = "Android";
  else if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS / iPadOS";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Mac OS X|Macintosh/i.test(ua)) os = "macOS";
  else if (/CrOS/i.test(ua)) os = "ChromeOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  let deviceType: CoarseDeviceInfo["deviceType"] = "unknown";
  if (/iPad|Tablet/i.test(ua)) deviceType = "tablet";
  else if (/Mobi|Android|iPhone/i.test(ua)) deviceType = "mobile";
  else if (/Windows|Macintosh|Mac OS X|Linux|CrOS/i.test(ua)) {
    deviceType = maxTouchPoints > 1 && /Macintosh/i.test(ua) ? "tablet" : "desktop";
  }

  return { browser, os, deviceType };
}

/* ─────────────────────────── Misc ─────────────────────────── */

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function errorMessage(error: unknown, fallback = "Something went wrong"): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return fallback;
}
