import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildIceServers, hashPairingCode, hashSecret, safeEqualHex } from "../src/security/crypto.js";

describe("signaling configuration", () => {
  it("loads safe defaults and parses lists", () => {
    const config = loadConfig({});
    expect(config.port).toBe(8787);
    expect(config.webOrigins).toEqual(["http://localhost:5173"]);
    expect(config.webDistDir).toBeNull();
    expect(config.stunServers.length).toBeGreaterThan(0);
    expect(config.turn).toBeNull();
    expect(config.sessionTtlMs).toBe(300_000);
  });

  it("parses origins, TURN with shared secret and rate limits", () => {
    const config = loadConfig({
      WEB_ORIGIN: "https://drop.example.com, https://www.drop.example.com/path",
      TURN_URLS: "turn:turn.example.com:3478?transport=udp, turns:turn.example.com:5349?transport=tcp",
      TURN_SECRET: "s3cret",
      TURN_TTL: "600",
      STUN_SERVERS: "stun:stun.example.com:3478",
      SESSION_TTL: "120",
      WEB_DIST_DIR: "apps/web/dist",
    });
    expect(config.webOrigins).toEqual(["https://drop.example.com", "https://www.drop.example.com"]);
    expect(config.webDistDir).toBe(path.resolve("apps/web/dist"));
    expect(config.turn?.urls).toHaveLength(2);
    expect(config.turn?.secret).toBe("s3cret");
    expect(config.turn?.ttlSeconds).toBe(600);
    expect(config.sessionTtlMs).toBe(120_000);
  });

  it("rejects invalid configuration instead of silently weakening it", () => {
    expect(() => loadConfig({ WEB_ORIGIN: "ftp://example.com" })).toThrow();
    expect(() => loadConfig({ WEB_ORIGIN: "" })).toThrow();
    expect(() => loadConfig({ SESSION_TTL: "5" })).toThrow();
    expect(() => loadConfig({ MAX_SESSION_PEERS: "5" })).toThrow();
    expect(() => loadConfig({ TURN_URLS: "turn:turn.example.com:3478" })).toThrow(/credentials/i);
    expect(() => loadConfig({ LOG_LEVEL: "verbose" })).toThrow();
  });
});

describe("crypto helpers", () => {
  it("hashes secrets and compares them safely", () => {
    const hash = hashSecret("top-secret-token-value");
    expect(hash).toHaveLength(64);
    expect(hash).not.toContain("top-secret");
    expect(safeEqualHex(hash, hash)).toBe(true);
    expect(safeEqualHex(hash, hashSecret("other"))).toBe(false);
    expect(safeEqualHex("not-hex", "not-hex")).toBe(false);
    expect(hashPairingCode("ABC234", "salt")).not.toBe(hashPairingCode("ABC234", "other-salt"));
  });

  it("issues short-lived coturn REST credentials without exposing the secret", () => {
    const now = 1_800_000_000_000;
    const result = buildIceServers(
      ["stun:stun.example.com:3478"],
      {
        urls: ["turn:turn.example.com:3478"],
        username: "",
        credential: "",
        secret: "turn-shared-secret",
        ttlSeconds: 600,
      },
      now,
    );
    expect(result.turnEnabled).toBe(true);
    expect(result.turnTtlSeconds).toBe(600);
    expect(result.iceServers).toHaveLength(2);
    const turn = result.iceServers[1]!;
    expect(turn.username).toBe(`${Math.floor(now / 1000) + 600}:fosi-drop`);
    expect(typeof turn.credential).toBe("string");
    expect(turn.credential).not.toBe("turn-shared-secret");
    expect(JSON.stringify(result)).not.toContain("turn-shared-secret");
  });

  it("supports static TURN credentials when explicitly configured", () => {
    const result = buildIceServers(
      [],
      {
        urls: ["turn:turn.example.com:3478"],
        username: "static-user",
        credential: "static-password",
        secret: "",
        ttlSeconds: 3600,
      },
      0,
    );
    expect(result.iceServers).toEqual([
      { urls: ["turn:turn.example.com:3478"], username: "static-user", credential: "static-password" },
    ]);
    expect(result.turnTtlSeconds).toBeNull();
  });
});
