import { describe, expect, it } from "vitest";
import {
  detectCoarseDevice,
  formatBytes,
  formatCountdown,
  formatEta,
  formatSpeed,
  percentOf,
  sanitizeFileName,
  sanitizeRelativePath,
  uniqueFileName,
} from "../src/index.js";

describe("formatting", () => {
  it("formats bytes, speeds and ETAs honestly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(10 * 1024 * 1024)).toBe("10.0 MB");
    expect(formatSpeed(0)).toBe("—");
    expect(formatSpeed(1536)).toBe("1.5 KB/s");
    expect(formatEta(0, 100)).toBe("0s");
    expect(formatEta(1000, 0)).toBeNull();
    expect(formatEta(1000, 100)).toBe("10s");
    expect(formatEta(120_000, 1000)).toBe("2m 00s");
    expect(formatCountdown(61_000)).toBe("1:01");
    expect(percentOf(0, 0)).toBe(100);
    expect(percentOf(50, 200)).toBe(25);
  });
});

describe("file name safety", () => {
  it("sanitizes unsafe names without trusting extensions", () => {
    expect(sanitizeFileName("../../etc/passwd")).toBe(".._.._etc_passwd");
    expect(sanitizeFileName("bad\u0000name.txt")).toBe("bad_name.txt");
    expect(sanitizeFileName("CON")).toBe("_CON");
    expect(sanitizeFileName("...")).toBe("file");
    expect(sanitizeFileName("report.html")).toBe("report.html");
    expect(sanitizeFileName("")).toBe("file");
    expect(sanitizeFileName("a".repeat(300) + ".txt").length).toBeLessThanOrEqual(180);
  });

  it("strips traversal from relative folder paths", () => {
    expect(sanitizeRelativePath("album/2026/../../secret.txt", "secret.txt")).toBe("album/2026/secret.txt");
    expect(sanitizeRelativePath("notes.txt", "notes.txt")).toBeUndefined();
    expect(sanitizeRelativePath(undefined, "x")).toBeUndefined();
  });

  it("generates case-insensitive unique names for duplicate filenames", () => {
    const used = new Set<string>();
    const first = uniqueFileName("Photo.JPG", used);
    used.add(first);
    const second = uniqueFileName("photo.jpg", used);
    used.add(second);
    const third = uniqueFileName("photo.jpg", used);
    expect(first).toBe("Photo.JPG");
    expect(second).toBe("photo (1).jpg");
    expect(third).toBe("photo (2).jpg");
    expect(uniqueFileName("README", new Set(["README"]))).toBe("README (1)");
  });
});

describe("coarse device detection", () => {
  it("detects browser/OS labels without building a fingerprint", () => {
    const android = detectCoarseDevice(
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
      5,
    );
    expect(android).toEqual({ browser: "Chrome", os: "Android", deviceType: "mobile" });
    const mac = detectCoarseDevice(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15",
      0,
    );
    expect(mac).toEqual({ browser: "Safari", os: "macOS", deviceType: "desktop" });
    const windows = detectCoarseDevice(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
      0,
    );
    expect(windows.browser).toBe("Edge");
    expect(windows.os).toBe("Windows");
  });
});
