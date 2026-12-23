import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Browser, type BrowserContext, type Download, type Page } from "@playwright/test";

export interface TestFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
  sha256: string;
}

export function makeTestFile(name: string, mimeType: string, buffer: Buffer): TestFile {
  return { name, mimeType, buffer, sha256: sha256(buffer) };
}

export function makeTextFile(name: string, text: string): TestFile {
  return makeTestFile(name, "text/plain", Buffer.from(text, "utf8"));
}

export function makeBinaryFile(name: string, bytes: number): TestFile {
  return makeTestFile(name, "application/octet-stream", randomBytes(bytes));
}

export function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Creates an isolated browser context with the File System Access pickers
 * removed so the app takes its standard browser-download fallback, which
 * Playwright can observe as real downloads.
 */
export async function newContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext({ acceptDownloads: true });
  await context.addInitScript(() => {
    for (const key of ["showSaveFilePicker", "showDirectoryPicker"] as const) {
      try {
        Object.defineProperty(window, key, { value: undefined, configurable: true, writable: true });
      } catch {
        // Ignore: the property is not configurable in this browser.
      }
    }
  });
  return context;
}

/** Opens a host session on the "Send files" card and returns the pairing code. */
export async function startHostSession(page: Page, intent: "send" | "receive"): Promise<string> {
  await page.goto("/");
  if (intent === "send") {
    await page.getByRole("link", { name: /Send files/ }).click();
  } else {
    await page.getByRole("link", { name: /Receive files/ }).click();
  }
  const code = page.getByTestId("pairing-code");
  await expect(code).toBeVisible();
  const raw = (await code.textContent()) ?? "";
  const normalized = raw.replace(/[^A-Z0-9]/g, "");
  expect(normalized).toHaveLength(6);
  return normalized;
}

/** Joins a session from the /join screen with a manual pairing code. */
export async function joinWithCode(page: Page, code: string): Promise<void> {
  await page.goto("/#/join");
  await page.getByTestId("join-code-input").fill(code);
  await page.getByRole("button", { name: "Connect" }).click();
}

/** Host approves the pending request and both pages land on /session. */
export async function approvePairing(host: Page, guest: Page): Promise<void> {
  await expect(host.getByRole("button", { name: /Approve & connect/ })).toBeVisible();
  await host.getByRole("button", { name: /Approve & connect/ }).click();
  await expect(host).toHaveURL(/#\/session$/, { timeout: 20_000 });
  await expect(guest).toHaveURL(/#\/session$/, { timeout: 20_000 });
}

/** Waits until the UI confirms a direct, encrypted WebRTC connection. */
export async function expectDirectConnection(page: Page): Promise<void> {
  await expect(page.getByText("Direct P2P").first()).toBeVisible({ timeout: 30_000 });
}

/** Reads the pairing link shown on the host's pairing screen. */
export async function readPairingLink(host: Page): Promise<string> {
  const link = host.locator('p[title*="/#/join?t="]');
  await expect(link).toBeVisible();
  const url = await link.getAttribute("title");
  expect(url).toBeTruthy();
  return url!;
}

/** Waits for `count` downloads triggered by the page and returns their contents. */
export async function collectDownloads(
  page: Page,
  count: number,
  trigger: () => Promise<void>,
): Promise<Map<string, Buffer>> {
  const downloads: Download[] = [];
  const listener = (download: Download) => downloads.push(download);
  page.on("download", listener);
  try {
    await trigger();
    await expect.poll(() => downloads.length, { timeout: 30_000 }).toBe(count);
    const results = new Map<string, Buffer>();
    for (const download of downloads) {
      const path = await download.path();
      results.set(download.suggestedFilename(), await readFile(path));
    }
    return results;
  } finally {
    page.off("download", listener);
  }
}

export function expectFileMatches(actual: Buffer | undefined, expected: TestFile): void {
  expect(actual, `missing downloaded file ${expected.name}`).toBeDefined();
  expect(actual!.length, `size mismatch for ${expected.name}`).toBe(expected.buffer.length);
  expect(sha256(actual!), `SHA-256 mismatch for ${expected.name}`).toBe(expected.sha256);
}
