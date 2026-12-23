import { formatBytes, sanitizeRelativePath } from "@fosi-drop/shared";

export interface SelectionLimits {
  maxFilesPerTransfer: number;
  maxFileSize: number;
  maxTotalBytes: number;
}

export type SelectionCheck = { ok: true } | { ok: false; message: string };

/** Validates a user's selection against the limits advertised by the server. */
export function validateSelection(files: File[], limits: SelectionLimits): SelectionCheck {
  if (files.length === 0) return { ok: false, message: "No files were selected." };
  if (files.length > limits.maxFilesPerTransfer) {
    return {
      ok: false,
      message: `Too many files (${files.length}). You can send up to ${limits.maxFilesPerTransfer} files at once.`,
    };
  }
  let total = 0;
  for (const file of files) {
    if (file.size > limits.maxFileSize) {
      return {
        ok: false,
        message: `“${file.name}” is ${formatBytes(file.size)}, which is larger than the ${formatBytes(limits.maxFileSize)} per-file limit.`,
      };
    }
    total += file.size;
    if (total > limits.maxTotalBytes) {
      return {
        ok: false,
        message: `This selection is larger than the ${formatBytes(limits.maxTotalBytes)} total transfer limit. Choose fewer files.`,
      };
    }
  }
  return { ok: true };
}

export function filesFromFileList(list: FileList | null | undefined): File[] {
  if (!list) return [];
  return Array.from(list);
}

/* ─────────────────────────── Drag & drop (incl. folders) ─────────────────────────── */

interface FileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?(success: (file: File) => void, error: (error: unknown) => void): void;
  createReader?(): {
    readEntries(success: (entries: FileSystemEntryLike[]) => void, error: (error: unknown) => void): void;
  };
}

type DataTransferItemWithEntry = {
  kind: string;
  webkitGetAsEntry?: () => FileSystemEntryLike | null;
};

function entryFile(entry: FileSystemEntryLike): Promise<File> {
  return new Promise((resolve, reject) => {
    if (!entry.file) {
      reject(new Error("File entry is not readable."));
      return;
    }
    entry.file(resolve, reject);
  });
}

async function readDirectory(entry: FileSystemEntryLike): Promise<FileSystemEntryLike[]> {
  const reader = entry.createReader?.();
  if (!reader) return [];
  const all: FileSystemEntryLike[] = [];
  // readEntries returns results in batches; keep calling until it returns [].
  for (let guard = 0; guard < 500; guard += 1) {
    const batch = await new Promise<FileSystemEntryLike[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) break;
    all.push(...batch);
  }
  return all;
}

async function walkEntry(entry: FileSystemEntryLike, out: File[], cap: number): Promise<void> {
  if (out.length >= cap) return;
  if (entry.isFile) {
    try {
      const file = await entryFile(entry);
      const relative = entry.fullPath.replace(/^\/+/, "");
      const safeRelative = sanitizeRelativePath(relative, file.name);
      if (safeRelative) {
        try {
          Object.defineProperty(file, "webkitRelativePath", { value: safeRelative, configurable: true });
        } catch {
          // If the property cannot be defined the file is still sent by name.
        }
      }
      out.push(file);
    } catch {
      // Skip unreadable entries (permission errors, broken symlinks).
    }
    return;
  }
  if (entry.isDirectory) {
    try {
      const children = await readDirectory(entry);
      for (const child of children) {
        if (out.length >= cap) return;
        await walkEntry(child, out, cap);
      }
    } catch {
      // Skip unreadable directories.
    }
  }
}

/**
 * Collects dropped files, including files inside dropped folders. Must be
 * called synchronously from the drop handler because the DataTransfer is
 * emptied once the handler yields; entry handles are captured up front and
 * walked afterwards. Results are capped slightly above the per-transfer limit
 * so validation can report the problem accurately.
 */
export function collectDroppedFiles(dataTransfer: DataTransfer, cap: number): Promise<File[]> {
  const fallbackFiles = filesFromFileList(dataTransfer.files).slice(0, cap);
  const entries: FileSystemEntryLike[] = [];
  for (const item of Array.from(dataTransfer.items ?? [])) {
    if (item.kind !== "file") continue;
    try {
      const entry = (item as unknown as DataTransferItemWithEntry).webkitGetAsEntry?.();
      if (entry) entries.push(entry);
    } catch {
      // Fall back to dataTransfer.files below.
    }
  }
  if (entries.length === 0) return Promise.resolve(fallbackFiles);

  return (async () => {
    const out: File[] = [];
    for (const entry of entries) {
      if (out.length >= cap) break;
      await walkEntry(entry, out, cap);
    }
    // If the entries API produced nothing (unsupported), use plain files.
    return out.length > 0 ? out : fallbackFiles;
  })();
}

export function totalSize(files: File[]): number {
  let total = 0;
  for (const file of files) total += file.size;
  return total;
}
