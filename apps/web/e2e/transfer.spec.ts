import { expect, test, type Page } from "@playwright/test";
import {
  approvePairing,
  collectDownloads,
  expectDirectConnection,
  expectFileMatches,
  joinWithCode,
  makeBinaryFile,
  makeTextFile,
  newContext,
  readPairingLink,
  startHostSession,
} from "./helpers";

/** Counts raw chunk rows currently stored in the page's IndexedDB. */
async function countStoredChunks(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase | null>((resolve) => {
      const request = indexedDB.open("fosi-drop");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    });
    if (!db) return 0;
    try {
      if (!db.objectStoreNames.contains("chunks")) return 0;
      return await new Promise<number>((resolve) => {
        const tx = db.transaction("chunks", "readonly");
        const countRequest = tx.objectStore("chunks").count();
        countRequest.onsuccess = () => resolve(countRequest.result);
        countRequest.onerror = () => resolve(0);
      });
    } finally {
      db.close();
    }
  });
}

test("pairs with a code and transfers multiple files with verified downloads", async ({ browser }) => {
  const hostContext = await newContext(browser);
  const guestContext = await newContext(browser);
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();

  try {
    /* ── Pairing: host shows a code, guest types it, host approves ── */
    const code = await startHostSession(host, "send");
    await joinWithCode(guest, code);
    await expect(guest.getByText(/Waiting for .* to approve/)).toBeVisible();

    await expect(host.getByText(/wants to connect/)).toBeVisible();
    await approvePairing(host, guest);
    await expectDirectConnection(host);
    await expectDirectConnection(guest);

    await expect(host.getByRole("heading", { name: /Send files to/ })).toBeVisible();
    await expect(guest.getByRole("heading", { name: /Waiting for .* to choose files/ })).toBeVisible();

    /* ── Sender picks files: receiver must review and explicitly accept ── */
    const textFile = makeTextFile("hello.txt", "Hello from FOSI Drop!\n".repeat(400));
    const binaryFile = makeBinaryFile("payload.bin", 2_500_000);
    await host.getByTestId("file-input").setInputFiles([
      { name: textFile.name, mimeType: textFile.mimeType, buffer: textFile.buffer },
      { name: binaryFile.name, mimeType: binaryFile.mimeType, buffer: binaryFile.buffer },
    ]);

    await expect(guest.getByText("Incoming transfer")).toBeVisible();
    await expect(guest.getByText(/wants to send you 2 files/)).toBeVisible();
    await expect(guest.getByText(textFile.name)).toBeVisible();
    await expect(guest.getByText(binaryFile.name)).toBeVisible();

    // The sender is waiting for approval and no file bytes have arrived yet.
    await expect(host.getByRole("heading", { name: /Waiting for .* to accept/ })).toBeVisible();
    expect(await countStoredChunks(guest)).toBe(0);
    await expect(guest.getByRole("button", { name: /Accept & receive/ })).toBeVisible();

    /* ── Explicit acceptance starts the transfer ── */
    await guest.getByRole("button", { name: /Accept & receive/ }).click();

    await expect(host.getByText("All files sent")).toBeVisible({ timeout: 60_000 });
    await expect(guest.getByText("Your 2 files are ready")).toBeVisible({ timeout: 60_000 });
    await expect(guest.getByText("SHA-256 verified")).toBeVisible();
    expect(await countStoredChunks(guest)).toBeGreaterThan(0);

    /* ── Downloads fall back to real browser downloads and match hashes ── */
    const downloads = await collectDownloads(guest, 2, async () => {
      await guest.getByRole("button", { name: /Download all \(2\)/ }).click();
    });
    expectFileMatches(downloads.get(textFile.name), textFile);
    expectFileMatches(downloads.get(binaryFile.name), binaryFile);

    // Both files are marked as downloaded in the UI.
    await expect(guest.getByText("Downloaded")).toHaveCount(2);
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});

test("rejects an unknown pairing code without leaving the join screen", async ({ browser }) => {
  const context = await newContext(browser);
  const page = await context.newPage();
  try {
    await page.goto("/#/join");
    await page.getByTestId("join-code-input").fill("ZZZZZZ");
    await page.getByRole("button", { name: "Connect" }).click();
    await expect(
      page.getByText(/This session has expired or no longer exists|That code or QR code is invalid/),
    ).toBeVisible();
    await expect(page).toHaveURL(/#\/join$/);
    await expect(page.getByTestId("join-code-input")).toBeEditable();
    await expect(page.getByRole("button", { name: "Connect" })).toBeEnabled();
  } finally {
    await context.close();
  }
});

test("host can decline a connection request and the joiner is told", async ({ browser }) => {
  const hostContext = await newContext(browser);
  const guestContext = await newContext(browser);
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  try {
    const code = await startHostSession(host, "send");
    await joinWithCode(guest, code);

    await expect(host.getByText(/wants to connect/)).toBeVisible();
    await host.getByRole("button", { name: "Decline" }).click();

    await expect(host.getByTestId("pairing-code")).toBeVisible();
    await expect(host.getByText(/connection request was declined/)).toBeVisible();

    await expect(guest.getByText("Session ended")).toBeVisible();
    await expect(guest.getByText(/declined your request to connect/)).toBeVisible();
    await expect(guest).toHaveURL(/#\/join$/);
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});

test("pairing link joins automatically and the host can receive files", async ({ browser }) => {
  const hostContext = await newContext(browser);
  const guestContext = await newContext(browser);
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  try {
    /* ── Host waits to receive; guest opens the QR/pairing link ── */
    await startHostSession(host, "receive");
    await expect(host.getByRole("heading", { name: /Waiting for the sending device/ })).toBeVisible();
    const link = await readPairingLink(host);
    expect(link).toContain("/#/join?t=");

    await guest.goto(link);
    await expect(guest.getByText(/Waiting for .* to approve/)).toBeVisible();
    await expect(host.getByText(/This device wants to send you files/)).toBeVisible();
    await approvePairing(host, guest);
    await expectDirectConnection(host);
    await expectDirectConnection(guest);

    // Roles are reversed: the guest is now the sender.
    await expect(guest.getByRole("heading", { name: /Send files to/ })).toBeVisible();
    await expect(host.getByRole("heading", { name: /Waiting for .* to choose files/ })).toBeVisible();

    const file = makeBinaryFile("photo-roll.bin", 1_200_000);
    await guest.getByTestId("file-input").setInputFiles([
      { name: file.name, mimeType: file.mimeType, buffer: file.buffer },
    ]);

    await expect(host.getByText("Incoming transfer")).toBeVisible();
    await expect(host.getByText(/wants to send you 1 file/)).toBeVisible();
    expect(await countStoredChunks(host)).toBe(0);
    await host.getByRole("button", { name: /Accept & receive/ }).click();

    await expect(guest.getByText("All files sent")).toBeVisible({ timeout: 60_000 });
    await expect(host.getByText("Your file is ready")).toBeVisible({ timeout: 60_000 });

    const downloads = await collectDownloads(host, 1, async () => {
      await host.getByRole("button", { name: "Download", exact: true }).click();
    });
    expectFileMatches(downloads.get(file.name), file);
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});

test("receiver refresh while an offer is pending recovers the session and completes", async ({ browser }) => {
  const hostContext = await newContext(browser);
  const guestContext = await newContext(browser);
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  try {
    const code = await startHostSession(host, "send");
    await joinWithCode(guest, code);
    await approvePairing(host, guest);
    await expectDirectConnection(host);
    await expectDirectConnection(guest);

    const file = makeBinaryFile("after-refresh.bin", 700_000);
    const textFile = makeTextFile("notes.txt", "Resumed after the receiver reloaded.\n");
    await host.getByTestId("file-input").setInputFiles([
      { name: file.name, mimeType: file.mimeType, buffer: file.buffer },
      { name: textFile.name, mimeType: textFile.mimeType, buffer: textFile.buffer },
    ]);

    await expect(guest.getByText("Incoming transfer")).toBeVisible();

    /* ── Receiver reloads before accepting; sessionStorage + IndexedDB persist ── */
    await guest.reload();
    await expect(guest).toHaveURL(/#\/session$/);

    // The host re-offers and re-sends the manifest over a fresh DataChannel.
    await expect(guest.getByText("Incoming transfer")).toBeVisible({ timeout: 40_000 });
    await expect(guest.getByText(/wants to send you 2 files/)).toBeVisible();
    await expect(guest.getByText(file.name)).toBeVisible();
    await expect(host.getByRole("heading", { name: /Waiting for .* to accept/ })).toBeVisible({
      timeout: 40_000,
    });
    expect(await countStoredChunks(guest)).toBe(0);

    await guest.getByRole("button", { name: /Accept & receive/ }).click();
    await expect(host.getByText("All files sent")).toBeVisible({ timeout: 60_000 });
    await expect(guest.getByText("Your 2 files are ready")).toBeVisible({ timeout: 60_000 });

    const downloads = await collectDownloads(guest, 2, async () => {
      await guest.getByRole("button", { name: /Download all \(2\)/ }).click();
    });
    expectFileMatches(downloads.get(file.name), file);
    expectFileMatches(downloads.get(textFile.name), textFile);
  } finally {
    await hostContext.close();
    await guestContext.close();
  }
});
