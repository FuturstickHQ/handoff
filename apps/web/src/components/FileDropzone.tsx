import { useRef, useState, type DragEvent } from "react";
import { formatBytes } from "@fosi-drop/shared";
import {
  collectDroppedFiles,
  filesFromFileList,
  validateSelection,
  type SelectionLimits,
} from "../lib/files";
import { IconAlert, IconFile, IconFolder, IconUpload } from "./icons";
import { Button, Notice, cx } from "./ui";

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
          "relative flex flex-col items-center justify-center rounded-3xl border-2 border-dashed px-6 py-10 text-center transition-all duration-200 sm:py-12",
          dragging
            ? "border-accent bg-accent-soft"
            : "border-line-strong bg-surface-2/30 hover:border-line-strong hover:bg-surface-2/50",
          busy && "pointer-events-none opacity-60",
        )}
        data-testid="file-dropzone"
      >
        <div
          className={cx(
            "flex h-14 w-14 items-center justify-center rounded-2xl border text-2xl transition-colors",
            dragging
              ? "border-accent/40 bg-accent text-accent-ink"
              : "border-line bg-surface text-accent",
          )}
        >
          <IconUpload />
        </div>
        <h2 className="mt-4 font-display text-lg font-semibold tracking-tight text-fg">
          {collecting ? "Reading dropped items…" : dragging ? "Drop to add files" : "Drag & drop files or folders here"}
        </h2>
        <p className="mt-1 max-w-md text-sm leading-relaxed text-muted">
          Files go straight to the other device over an encrypted peer-to-peer connection. Nothing is
          uploaded to a server.
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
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

        <p className="mt-4 text-xs text-faint">
          Up to {limits.maxFilesPerTransfer} files · {formatBytes(limits.maxFileSize)} per file ·{" "}
          {formatBytes(limits.maxTotalBytes)} per transfer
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
        <Notice tone="danger" icon={<IconAlert />} className="mt-3" action={
          <button type="button" className="text-xs font-medium underline underline-offset-2" onClick={() => setError(null)}>
            Dismiss
          </button>
        }>
          {error}
        </Notice>
      )}
    </div>
  );
}
