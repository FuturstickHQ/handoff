import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientConfig, getClientConfig } from "../src/lib/config";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    json: async () => body,
  } as Response;
}

describe("client config", () => {
  it("honors an empty ICE server list from the server", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      jsonResponse({
        protocolVersion: 1,
        iceServers: [],
        turnEnabled: false,
        turnTtlSeconds: null,
        sessionTtlSeconds: 120,
        limits: { maxFilesPerTransfer: 10, maxFileSize: 100, maxTotalBytes: 200, maxSessionPeers: 2 },
      }),
    ) as typeof fetch;

    const config = await fetchClientConfig();

    expect(config.source).toBe("server");
    expect(config.iceServers).toEqual([]);
    expect(config.turnEnabled).toBe(false);
    expect(config.sessionTtlSeconds).toBe(120);
    expect(config.limits.maxFilesPerTransfer).toBe(10);
  });

  it("keeps valid STUN and TURN servers returned by the server", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      jsonResponse({
        iceServers: [
          { urls: ["stun:stun.example.test:3478"], extra: "ignored" },
          { urls: "turn:turn.example.test:3478", username: "u", credential: "c" },
          { urls: [] },
          "not-an-object",
        ],
      }),
    ) as typeof fetch;

    const config = await fetchClientConfig();

    expect(config.source).toBe("server");
    expect(config.iceServers).toEqual([
      { urls: ["stun:stun.example.test:3478"] },
      { urls: ["turn:turn.example.test:3478"], username: "u", credential: "c" },
    ]);
    expect(config.protocolVersion).toBe(1);
    expect(config.limits.maxFilesPerTransfer).toBe(500);
  });

  it("falls back to public STUN defaults when the config endpoint fails", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("network down")) as typeof fetch;

    const config = await fetchClientConfig();

    expect(config.source).toBe("fallback");
    expect(config.iceServers.length).toBeGreaterThan(0);
    expect(config.turnEnabled).toBe(false);
  });

  it("falls back when the config endpoint returns an error status", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse({}, false)) as typeof fetch;

    const config = await fetchClientConfig();

    expect(config.source).toBe("fallback");
  });

  it("caches the fetched config until a refresh is forced", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ iceServers: [] }));
    globalThis.fetch = fetchMock as typeof fetch;

    const first = await getClientConfig(true);
    const second = await getClientConfig();
    await getClientConfig(true);

    expect(first).toBe(second);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
