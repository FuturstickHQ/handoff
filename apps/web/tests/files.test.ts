import { describe, expect, it } from "vitest";
import {
  collectDroppedFiles,
  filesFromFileList,
  totalSize,
  validateSelection,
} from "../src/lib/files";

function makeFile(name: string, bytes: number): File {
  return new File([new Uint8Array(bytes)], name, { type: "application/octet-stream" });
}

const LIMITS = {
  maxFilesPerTransfer: 3,
  maxFileSize: 1000,
  maxTotalBytes: 1500,
};

describe("validateSelection", () => {
  it("rejects an empty selection", () => {
    const result = validateSelection([], LIMITS);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/No files/);
  });

  it("accepts selections within limits, including empty files", () => {
    expect(validateSelection([makeFile("a.txt", 100), makeFile("empty.txt", 0)], LIMITS)).toEqual({
      ok: true,
    });
  });

  it("rejects too many files", () => {
    const files = [makeFile("a", 1), makeFile("b", 1), makeFile("c", 1), makeFile("d", 1)];
    const result = validateSelection(files, LIMITS);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/Too many files/);
  });

  it("rejects a file over the per-file limit and names it", () => {
    const result = validateSelection([makeFile("huge.bin", 1001)], LIMITS);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("huge.bin");
  });

  it("rejects selections over the total size limit", () => {
    const result = validateSelection([makeFile("a.bin", 800), makeFile("b.bin", 800)], LIMITS);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/total transfer limit/);
  });
});

describe("file list helpers", () => {
  it("converts FileList-like objects and sums sizes", () => {
    const a = makeFile("a.txt", 10);
    const b = makeFile("b.txt", 32);
    const list = { 0: a, 1: b, length: 2, item: (index: number) => (index === 0 ? a : b) } as unknown as FileList;
    const files = filesFromFileList(list);
    expect(files).toHaveLength(2);
    expect(totalSize(files)).toBe(42);
    expect(filesFromFileList(null)).toEqual([]);
  });
});

interface FakeEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?: (success: (file: File) => void, error: (error: unknown) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: FakeEntry[]) => void, error: (error: unknown) => void) => void;
  };
}

function fileEntry(name: string, fullPath: string, content: string): FakeEntry {
  return {
    isFile: true,
    isDirectory: false,
    name,
    fullPath,
    file: (success) => success(new File([content], name, { type: "text/plain" })),
  };
}

function directoryEntry(name: string, fullPath: string, batches: FakeEntry[][]): FakeEntry {
  return {
    isFile: false,
    isDirectory: true,
    name,
    fullPath,
    createReader: () => {
      let index = 0;
      return {
        readEntries: (success) => {
          const batch = batches[index] ?? [];
          index += 1;
          success(batch);
        },
      };
    },
  };
}

function dataTransferWith(entries: FakeEntry[] | null, fallbackFiles: File[]): DataTransfer {
  const items = (entries ?? []).map((entry) => ({
    kind: "file",
    webkitGetAsEntry: () => entry,
  }));
  const files = Object.assign([...fallbackFiles], {
    item: (index: number) => fallbackFiles[index] ?? null,
  });
  return { items, files } as unknown as DataTransfer;
}

describe("collectDroppedFiles", () => {
  it("falls back to dataTransfer.files when no entries are exposed", async () => {
    const plain = [makeFile("one.txt", 3), makeFile("two.txt", 4)];
    const result = await collectDroppedFiles(dataTransferWith(null, plain), 10);
    expect(result.map((file) => file.name)).toEqual(["one.txt", "two.txt"]);
  });

  it("walks dropped folders in batches and preserves sanitized relative paths", async () => {
    const nested = fileEntry("photo.jpg", "/Trip/2026/photo.jpg", "jpg");
    const root = directoryEntry("Trip", "/Trip", [[nested], [fileEntry("notes.txt", "/Trip/notes.txt", "hi")], []]);
    const result = await collectDroppedFiles(dataTransferWith([root], []), 10);
    expect(result.map((file) => file.name).sort()).toEqual(["notes.txt", "photo.jpg"]);
    const photo = result.find((file) => file.name === "photo.jpg") as File & { webkitRelativePath?: string };
    expect(photo.webkitRelativePath).toBe("Trip/2026/photo.jpg");
  });

  it("caps the number of collected files", async () => {
    const entries = Array.from({ length: 6 }, (_, index) =>
      fileEntry(`f${index}.txt`, `/f${index}.txt`, "x"),
    );
    const result = await collectDroppedFiles(dataTransferWith(entries, []), 3);
    expect(result).toHaveLength(3);
  });
});
