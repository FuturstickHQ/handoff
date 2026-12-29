import type { ReactNode } from "react";
import type { FileProgress } from "@fosi-drop/transfer-engine";
import { formatBytes, percentOf } from "@fosi-drop/shared";
import { IconAlert, IconCheckCircle, IconFile, IconRetry } from "./icons";
import { Badge, Button, ProgressBar, cx, type BadgeTone } from "./ui";

function fileCategory(name: string, mime: string): "image" | "video" | "audio" | "archive" | "document" {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (mime.startsWith("image/") || ["jpg", "jpeg", "png", "gif", "webp", "heic", "svg", "avif"].includes(ext)) return "image";
  if (mime.startsWith("video/") || ["mp4", "mov", "mkv", "webm", "avi"].includes(ext)) return "video";
  if (mime.startsWith("audio/") || ["mp3", "wav", "flac", "m4a", "ogg"].includes(ext)) return "audio";
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz"].includes(ext)) return "archive";
  return "document";
}

const CATEGORY_CLASSES: Record<ReturnType<typeof fileCategory>, string> = {
  image: "bg-violet/10 text-violet border-violet/20",
  video: "bg-accent-soft text-accent border-accent/20",
  audio: "bg-warn/10 text-warn border-warn/20",
  archive: "bg-warn/10 text-warn border-warn/20",
  document: "bg-surface-2 text-muted border-line",
};

export function FileTypeTile({ name, mime, className }: { name: string; mime: string; className?: string }) {
  const category = fileCategory(name, mime);
  return (
    <span
      className={cx(
        "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-lg shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]",
        CATEGORY_CLASSES[category],
        className,
      )}
      aria-hidden="true"
    >
      <IconFile />
    </span>
  );
}

export function fileStatusLabel(status: FileProgress["status"]): string {
  switch (status) {
    case "pending":
      return "Queued";
    case "hashing":
      return "Hashing…";
    case "queued":
      return "Ready";
    case "pending-accept":
      return "Waiting for approval";
    case "sending":
      return "Sending";
    case "receiving":
      return "Receiving";
    case "verifying":
      return "Verifying SHA-256…";
    case "verified":
      return "Verified";
    case "failed":
      return "Failed";
    case "canceled":
      return "Canceled";
  }
}

function statusTone(status: FileProgress["status"]): BadgeTone {
  switch (status) {
    case "verified":
      return "ok";
    case "failed":
      return "danger";
    case "sending":
    case "receiving":
      return "accent";
    case "verifying":
    case "hashing":
      return "violet";
    case "pending-accept":
      return "warn";
    default:
      return "neutral";
  }
}

export interface FileRowProps {
  file: FileProgress;
  /** Show per-file progress bar for active states. */
  showProgress?: boolean;
  onRetry?: (fileId: string) => void;
  retryLabel?: string;
  trailing?: ReactNode;
  className?: string;
}

export function FileRow({ file, showProgress = true, onRetry, retryLabel = "Retry", trailing, className }: FileRowProps) {
  const displayName = file.relativePath ?? file.name;
  const active =
    file.status === "sending" ||
    file.status === "receiving" ||
    file.status === "verifying" ||
    file.status === "hashing";
  const percent = percentOf(file.bytesTransferred, file.size);
  const hasProgress = showProgress && active;

  return (
    <li className={cx("flex items-start gap-3 py-3.5", className)}>
      <FileTypeTile name={file.name} mime={file.mime} />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-[0.925rem] font-medium text-fg" title={displayName}>
              {displayName}
            </p>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-faint">
              <span className="tabular-nums">{formatBytes(file.size)}</span>
              {file.size > 0 && (file.status === "sending" || file.status === "receiving") && (
                <span className="tabular-nums">
                  {formatBytes(file.bytesTransferred)} of {formatBytes(file.size)} ({Math.floor(percent)}%)
                </span>
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {file.status === "verified" ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ok">
                <IconCheckCircle className="text-base" />
                Verified
              </span>
            ) : file.status === "failed" ? (
              <Badge tone="danger" dot>
                Failed
              </Badge>
            ) : (
              <Badge tone={statusTone(file.status)}>{fileStatusLabel(file.status)}</Badge>
            )}
            {trailing}
          </div>
        </div>

        {hasProgress && (
          <div className="mt-2.5">
            <ProgressBar
              value={file.status === "verifying" ? null : percent}
              indeterminate={file.status === "verifying"}
              className="h-1.5"
              label={`${displayName} progress`}
            />
          </div>
        )}

        {file.error && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-danger">
            <IconAlert className="text-sm" />
            <span className="min-w-0 flex-1">{file.error}</span>
            {onRetry && file.status === "failed" && (
              <Button
                size="sm"
                variant="danger"
                icon={<IconRetry />}
                onClick={() => onRetry(file.fileId)}
              >
                {retryLabel}
              </Button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}
