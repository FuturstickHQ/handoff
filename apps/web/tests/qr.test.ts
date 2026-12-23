import { describe, expect, it } from "vitest";
import { renderQrDataUrl } from "../src/lib/qr";

describe("renderQrDataUrl", () => {
  it("renders a PNG data URL for a pairing link", async () => {
    const url = "https://drop.example.test/#/join?t=abcdefghijklmnopqrstuvwx";
    const dataUrl = await renderQrDataUrl(url);
    expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(dataUrl.length).toBeGreaterThan(200);
  });

  it("produces different codes for different payloads", async () => {
    const a = await renderQrDataUrl("https://drop.example.test/#/join?t=aaaaaaaaaaaaaaaaaaaaaaaa");
    const b = await renderQrDataUrl("https://drop.example.test/#/join?t=bbbbbbbbbbbbbbbbbbbbbbbb");
    expect(a).not.toBe(b);
  });
});
