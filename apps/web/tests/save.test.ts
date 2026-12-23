import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileReceiver } from "@fosi-drop/transfer-engine";
import {
  saveAllWithDownloads,
  saveWithDownload,
  saveWithPicker,
  supportsDirectoryPicker,
  supportsFileSystemAccess,
  triggerDownload,
} from "../src/lib/save";

describe("save helpers", () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const captured: { anchor: HTMLAnchorElement | null } = { anchor: null };
  let clickSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    captured.anchor = null;
    URL.createObjectURL = vi.fn(() => "blob:mock-url");
    URL.revokeObjectURL = vi.fn();
    clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      captured.anchor = this;
    });
    delete window.showSaveFilePicker;
    delete window.showDirectoryPicker;
  });

  afterEach(() => {
    clickSpy.mockRestore();
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    delete window.showSaveFilePicker;
    delete window.showDirectoryPicker;
    vi.useRealTimers();
  });

  it("detects File System Access support", () => {
    expect(supportsFileSystemAccess()).toBe(false);
    expect(supportsDirectoryPicker()).toBe(false);
    window.showSaveFilePicker = vi.fn();
    window.showDirectoryPicker = vi.fn();
    expect(supportsFileSystemAccess()).toBe(true);
    expect(supportsDirectoryPicker()).toBe(true);
  });

  it("triggers a browser download with a sanitized file name", () => {
    vi.useFakeTimers();
    triggerDownload(new Blob(["hello"]), 'bad:name?.txt');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(captured.anchor).not.toBeNull();
    expect(captured.anchor!.download).toBe("bad_name_.txt");
    expect(captured.anchor!.href).toBe("blob:mock-url");
    expect(document.body.contains(captured.anchor!)).toBe(false);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
  });

  it("streams through the save picker and returns saved", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn().mockResolvedValue(undefined);
    const abort = vi.fn().mockResolvedValue(undefined);
    const picker = vi.fn().mockResolvedValue({
      kind: "file",
      name: "out.txt",
      createWritable: vi.fn().mockResolvedValue({ write, close, abort }),
    });
    window.showSaveFilePicker = picker as unknown as typeof window.showSaveFilePicker;

    const saveFileToWritable = vi.fn(async (_fileId: string, writable: { write: (c: Blob) => Promise<void>; close: () => Promise<void> }) => {
      await writable.write(new Blob(["abc"]));
      await writable.close();
    });
    const receiver = { saveFileToWritable } as unknown as FileReceiver;

    const outcome = await saveWithPicker(receiver, "file-1", "my:file?.txt");

    expect(outcome).toBe("saved");
    expect(picker).toHaveBeenCalledWith({ suggestedName: "my_file_.txt" });
    expect(saveFileToWritable).toHaveBeenCalledWith("file-1", expect.objectContaining({ write: expect.any(Function), close: expect.any(Function) }));
    expect(write).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(abort).not.toHaveBeenCalled();
  });

  it("treats a dismissed picker as canceled without touching the receiver", async () => {
    window.showSaveFilePicker = vi
      .fn()
      .mockRejectedValue(new DOMException("The user aborted a request.", "AbortError")) as unknown as typeof window.showSaveFilePicker;
    const saveFileToWritable = vi.fn();
    const receiver = { saveFileToWritable } as unknown as FileReceiver;

    await expect(saveWithPicker(receiver, "file-1", "a.txt")).resolves.toBe("canceled");
    expect(saveFileToWritable).not.toHaveBeenCalled();
  });

  it("aborts the writable when streaming fails", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn().mockResolvedValue(undefined);
    const abort = vi.fn().mockResolvedValue(undefined);
    window.showSaveFilePicker = vi.fn().mockResolvedValue({
      kind: "file",
      name: "out.txt",
      createWritable: vi.fn().mockResolvedValue({ write, close, abort }),
    }) as unknown as typeof window.showSaveFilePicker;
    const receiver = {
      saveFileToWritable: vi.fn().mockRejectedValue(new Error("disk full")),
    } as unknown as FileReceiver;

    await expect(saveWithPicker(receiver, "file-1", "out.txt")).rejects.toThrow("disk full");
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("falls back to a Blob download when no picker is available", async () => {
    const getFileBlob = vi.fn().mockResolvedValue(new Blob(["data"]));
    const receiver = { getFileBlob } as unknown as FileReceiver;

    await saveWithDownload(receiver, "file-9", "report.pdf");

    expect(getFileBlob).toHaveBeenCalledWith("file-9");
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(captured.anchor!.download).toBe("report.pdf");
  });

  it("downloads all files with unique names", async () => {
    const names: string[] = [];
    clickSpy.mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    const getFileBlob = vi.fn().mockResolvedValue(new Blob(["x"]));
    const receiver = { getFileBlob } as unknown as FileReceiver;

    const count = await saveAllWithDownloads(receiver, [
      { fileId: "1", name: "report.pdf" },
      { fileId: "2", name: "report.pdf" },
      { fileId: "3", name: "notes.txt" },
    ]);

    expect(count).toBe(3);
    expect(getFileBlob).toHaveBeenCalledTimes(3);
    expect(names).toEqual(["report.pdf", "report (1).pdf", "notes.txt"]);
  });
});
