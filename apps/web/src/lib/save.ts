import { sanitizeFileName, uniqueFileName } from "@fosi-drop/shared";
import type { FileReceiver } from "@fosi-drop/transfer-engine";

export function supportsFileSystemAccess(): boolean {
  return typeof window !== "undefined" && typeof window.showSaveFilePicker === "function";
}

export function supportsDirectoryPicker(): boolean {
  return typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
}

export type SaveOutcome = "saved" | "canceled";

/**
 * Streams a verified file into a user-chosen location via the File System
 * Access API. Must be called from a user gesture. Chunks are never buffered
 * into a single in-memory Blob.
 */
export async function saveWithPicker(
  receiver: FileReceiver,
  fileId: string,
  suggestedName: string,
): Promise<SaveOutcome> {
  const picker = window.showSaveFilePicker;
  if (!picker) throw new Error("This browser does not support the save file picker.");
  let handle: FileSystemFileHandle;
  try {
    handle = await picker({ suggestedName: sanitizeFileName(suggestedName) });
  } catch (error) {
    if (error instanceof DOMException && (error.name === "AbortError" || error.name === "NotAllowedError")) {
      // AbortError = user closed the dialog. NotAllowedError can mean the
      // gesture expired; treat it as "nothing saved" without alarming the user.
      return "canceled";
    }
    throw error;
  }
  const writable = await handle.createWritable();
  try {
    await receiver.saveFileToWritable(fileId, {
      write: async (chunk) => {
        await writable.write(chunk);
      },
      close: async () => {
        await writable.close();
      },
    });
  } catch (error) {
    try {
      await writable.abort?.();
    } catch {
      // Ignore abort failures.
    }
    throw error;
  }
  return "saved";
}

/** Triggers a browser download for a Blob. Only ever called from a user action. */
export function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = sanitizeFileName(fileName);
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Give the browser time to start reading the blob before revoking it.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Loads a verified file as a Blob and triggers a browser download. */
export async function saveWithDownload(
  receiver: FileReceiver,
  fileId: string,
  suggestedName: string,
): Promise<void> {
  const blob = await receiver.getFileBlob(fileId);
  triggerDownload(blob, suggestedName);
}

export interface SaveAllItem {
  fileId: string;
  name: string;
}

/**
 * Saves every verified file into a user-chosen folder via the File System
 * Access API. Must be called from a user gesture. Returns "canceled" if the
 * user dismisses the folder picker.
 */
export async function saveAllWithDirectoryPicker(
  receiver: FileReceiver,
  items: SaveAllItem[],
): Promise<SaveOutcome> {
  const picker = window.showDirectoryPicker;
  if (!picker) throw new Error("This browser does not support choosing a folder.");
  let directory: FileSystemDirectoryHandle;
  try {
    directory = await picker({ mode: "readwrite" });
  } catch (error) {
    if (error instanceof DOMException && (error.name === "AbortError" || error.name === "NotAllowedError")) {
      return "canceled";
    }
    throw error;
  }
  const used = new Set<string>();
  for (const item of items) {
    const unique = uniqueFileName(item.name, used);
    used.add(unique);
    const handle = await directory.getFileHandle(unique, { create: true });
    const writable = await handle.createWritable();
    try {
      await receiver.saveFileToWritable(item.fileId, {
        write: async (chunk) => {
          await writable.write(chunk);
        },
        close: async () => {
          await writable.close();
        },
      });
    } catch (error) {
      try {
        await writable.abort?.();
      } catch {
        // Ignore abort failures.
      }
      throw error;
    }
  }
  return "saved";
}

/**
 * Saves every verified file using browser downloads with unique, sanitized
 * names. Downloads are staggered slightly because browsers throttle bursts.
 */
export async function saveAllWithDownloads(receiver: FileReceiver, items: SaveAllItem[]): Promise<number> {
  const used = new Set<string>();
  let count = 0;
  for (const item of items) {
    const unique = uniqueFileName(item.name, used);
    used.add(unique);
    await saveWithDownload(receiver, item.fileId, unique);
    count += 1;
    if (count < items.length) await new Promise((resolve) => window.setTimeout(resolve, 250));
  }
  return count;
}
