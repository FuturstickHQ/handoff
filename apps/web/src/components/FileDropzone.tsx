import { useRef, useState, type DragEvent } from "react";
import { formatBytes } from "@fosi-drop/shared";
import {
  collectDroppedFiles,
  filesFromFileList,
  validateSelection,
  type SelectionLimits,
} from "../lib/files";
import { IconAlert, IconFile, IconFolder, IconUpload } from "./icons";
import { Button, Notice, Spinner, cx } from "./ui";

export interface FileDropzoneProps {
  limits: SelectionLimits;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
}

export function FileDropzone({ limits, disabled = false, onFiles }: FileDropzoneProps) {
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collecting, setCollecting] = useState(false);
  const filesInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepth = useRef(0);

  const accept = (files: File[]) => {
    const check = validateSelection(files, limits);
    if (!check.ok) {
      setError(check.message);
      return;
    }
    setError(null);
    onFiles(files);
  };

  const handlePicked = (list: FileList | null, input: HTMLInputElement) => {
    const files = filesFromFileList(list);
    input.value = "";
    if (files.length > 0) accept(files);
  };

  const onDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (disabled) return;
    dragDepth.current += 1;
    if (event.dataTransfer.types.includes("Files")) setDragging(true);
  };

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!disabled) event.dataTransfer.dropEffect = "copy";
  };

  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (disabled || collecting) return;
    setCollecting(true);
    setError(null);
    // collectDroppedFiles captures the entries synchronously before awaiting.
    void collectDroppedFiles(event.dataTransfer, limits.maxFilesPerTransfer + 1)
      .then((files) => accept(files))
      .catch(() => setError("Could not read the dropped items. Try choosing files instead."))
      .finally(() => setCollecting(false));
  };

  const busy = disabled || collecting;

  return (
    <div>
      <div
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={cx(
          "group relative flex flex-col items-center justify-center overflow-hidden rounded-[28px] border-2 border-dashed px-6 py-11 text-center transition-all duration-300 sm:py-14",
          dragging
            ? "scale-[1.01] border-accent bg-accent-soft shadow-[0_0_0_6px_color-mix(in_srgb,var(--c-accent)_10%,transparent),0_30px_70px_-30px_var(--c-accent)]"
            : "border-line-strong bg-surface-2/30 hover:border-accent/35 hover:bg-surface-2/50",
          busy && "pointer-events-none opacity-60",
        )}
        data-testid="file-dropzone"
      >
        <div
          className="dot-grid pointer-events-none absolute inset-0 opacity-40 [mask-image:radial-gradient(ellipse_at_center,black,transparent_72%)]"
          aria-hidden="true"
        />
        <div
          className={cx(
            "relative flex h-16 w-16 items-center justify-center rounded-2xl border text-2xl transition-all duration-300",
            dragging
              ? "scale-105 border-accent/50 bg-accent text-accent-ink shadow-[0_18px_40px_-16px_var(--c-accent)]"
              : "border-line bg-surface text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_14px_30px_-18px_rgba(0,0,0,0.6)] group-hover:-translate-y-0.5 group-hover:border-accent/35",
          )}
        >
          {collecting ? <Spinner className="h-6 w-6" /> : <IconUpload />}
        </div>
        <h2 className="relative mt-5 font-display text-lg font-semibold tracking-tight text-fg sm:text-xl">
          {collecting ? "Reading dropped items…" : dragging ? "Drop to add files" : "Drag & drop files or folders here"}
        </h2>
        <p className="relative mt-2 max-w-md text-sm leading-relaxed text-muted">
          Files go straight to the other device over an encrypted peer-to-peer connection. Nothing is
          uploaded to a server.
        </p>

        <div className="relative mt-6 flex flex-wrap items-center justify-center gap-2">
          <Button
            variant="primary"
            icon={<IconFile />}
            onClick={() => filesInputRef.current?.click()}
            disabled={busy}
          >
            Choose files
          </Button>
          <Button
            variant="secondary"
            icon={<IconFolder />}
            onClick={() => folderInputRef.current?.click()}
            disabled={busy}
          >
            Choose folder
          </Button>
        </div>

        <p className="relative mt-5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-faint">
          <span>Up to {limits.maxFilesPerTransfer} files</span>
          <span className="h-3 w-px bg-line" aria-hidden="true" />
          <span>{formatBytes(limits.maxFileSize)} per file</span>
          <span className="h-3 w-px bg-line" aria-hidden="true" />
          <span>{formatBytes(limits.maxTotalBytes)} per transfer</span>
        </p>

        <input
          ref={filesInputRef}
          type="file"
          multiple
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
          data-testid="file-input"
          onChange={(event) => handlePicked(event.currentTarget.files, event.currentTarget)}
        />
        <input
          ref={folderInputRef}
          type="file"
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
          data-testid="folder-input"
          onChange={(event) => handlePicked(event.currentTarget.files, event.currentTarget)}
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        />
      </div>

      {error && (
        <Notice
          tone="danger"
          icon={<IconAlert />}
          className="mt-3"
          action={
            <button
              type="button"
              className="text-xs font-medium underline underline-offset-2"
              onClick={() => setError(null)}
            >
              Dismiss
            </button>
          }
        >
          {error}
        </Notice>
      )}
    </div>
  );
}
