import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import type { PublicPeer } from "@fosi-drop/protocol";
import type { FileProgress, TransferSnapshot } from "@fosi-drop/transfer-engine";
import {
  errorMessage,
  formatBytes,
  formatEta,
  formatSpeed,
  percentOf,
} from "@fosi-drop/shared";
import { ConnectionBadge } from "./ConnectionBadge";
import { FileDropzone } from "./FileDropzone";
import { FileRow } from "./FileRow";
import { deviceSummary } from "./PairingPanel";
import { ConfirmDialog } from "./ConfirmDialog";
import {
  IconAlert,
  IconCheck,
  IconCheckCircle,
  IconDownload,
  IconInfo,
  IconLock,
  IconPause,
  IconPlay,
  IconRetry,
  IconShield,
  IconTrash,
  IconUpload,
  IconZap,
} from "./icons";
import { Badge, Button, Card, Notice, ProgressBar, Spinner, cx } from "./ui";
import { useTransferMetrics } from "../hooks/useTransferMetrics";
import { supportsDirectoryPicker, supportsFileSystemAccess } from "../lib/save";
import {
  acceptIncomingTransfer,
  cancelTransfer,
  clearReceivedTransfer,
  dismissTransferError,
  leaveSession,
  pauseTransfer,
  prepareNewTransfer,
  rejectIncomingTransfer,
  resumeTransfer,
  retryFailedFile,
  saveAllReceivedFiles,
  saveReceivedFile,
  startSendingFiles,
  useSessionStore,
} from "../stores/sessionStore";

type DialogKind = "leave" | "cancel" | "clear" | null;

const ACTIVE_STATUSES: ReadonlySet<TransferSnapshot["status"]> = new Set([
  "hashing",
  "awaiting-accept",
  "incoming",
  "connecting",
  "transferring",
  "verifying",
  "paused",
  "reconnecting",
]);

function PeerAvatar({ peer }: { peer: PublicPeer }) {
  const initial = peer.displayName.trim().charAt(0).toUpperCase() || "?";
  return (
    <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-accent/30 bg-[linear-gradient(160deg,var(--c-accent-soft),color-mix(in_srgb,var(--c-violet)_14%,transparent))] font-display text-lg font-semibold text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]">
      {initial}
    </span>
  );
}

function SuccessIcon() {
  return (
    <span className="pulse-rings relative flex h-16 w-16 items-center justify-center rounded-3xl border border-ok/30 bg-accent-soft text-3xl text-ok shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_18px_40px_-18px_var(--c-ok)]">
      <IconCheckCircle />
    </span>
  );
}

function FileListCard({
  transfer,
  onRetry,
  retryLabel,
  renderTrailing,
  title = "Files",
}: {
  transfer: TransferSnapshot;
  onRetry?: (fileId: string) => void;
  retryLabel?: string;
  renderTrailing?: (file: FileProgress) => ReactNode;
  title?: string;
}) {
  if (transfer.files.length === 0) return null;
  return (
    <Card className="p-4 sm:p-6">
      <div className="mb-1 flex items-center justify-between gap-3 px-1">
        <h3 className="flex items-center gap-2 font-display text-base font-semibold tracking-tight text-fg">
          {title}
          <span className="rounded-full border border-line bg-surface-2/70 px-2 py-0.5 text-[0.68rem] font-semibold tabular-nums text-faint">
            {transfer.files.length}
          </span>
        </h3>
        <span className="text-xs font-medium tabular-nums text-muted">{formatBytes(transfer.totalBytes)}</span>
      </div>
      <ul className="divide-y divide-line/80">
        {transfer.files.map((file) => (
          <FileRow
            key={file.fileId}
            file={file}
            onRetry={onRetry}
            retryLabel={retryLabel}
            trailing={renderTrailing?.(file)}
          />
        ))}
      </ul>
    </Card>
  );
}

export function TransferPanel() {
  const navigate = useNavigate();
  const transfer = useSessionStore((state) => state.transfer);
  const connection = useSessionStore((state) => state.connection);
  const signaling = useSessionStore((state) => state.signaling);
  const transferError = useSessionStore((state) => state.transferError);
  const session = useSessionStore((state) => state.session);
  const selfPeerId = useSessionStore((state) => state.selfPeerId);
  const config = useSessionStore((state) => state.config);
  const peerOffline = useSessionStore((state) => state.peerOffline);

  const self = selfPeerId && session ? session.peers.find((peer) => peer.id === selfPeerId) ?? null : null;
  const other = selfPeerId && session ? session.peers.find((peer) => peer.id !== selfPeerId) ?? null : null;
  const role = self?.role ?? "receiver";

  const metrics = useTransferMetrics(transfer);
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const [savingId, setSavingId] = useState<string | null>(null);
  const [saveAllBusy, setSaveAllBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [leaving, setLeaving] = useState(false);

  const isFsa = supportsFileSystemAccess();
  const isDirPicker = supportsDirectoryPicker();

  useEffect(() => {
    setSavedIds(new Set());
    setSaveError(null);
    setSavingId(null);
    setSaveAllBusy(false);
  }, [transfer.transferId]);

  const verifiedFiles = useMemo(
    () => transfer.files.filter((file) => file.status === "verified"),
    [transfer.files],
  );
  const unsavedCount = verifiedFiles.filter((file) => !savedIds.has(file.fileId)).length;

  if (!session || !self || !other) return null;

  const status = transfer.status;
  const limits = config?.limits ?? {
    maxFilesPerTransfer: 500,
    maxFileSize: 4 * 1024 ** 4,
    maxTotalBytes: 8 * 1024 ** 4,
  };

  /* ─────────────────────────── Actions ─────────────────────────── */

  const requestLeave = () => {
    const active = ACTIVE_STATUSES.has(status);
    const unsaved = role === "receiver" && status === "completed" && unsavedCount > 0;
    if (active || unsaved) {
      setDialog("leave");
      return;
    }
    void doLeave();
  };

  const doLeave = async () => {
    setLeaving(true);
    setDialog(null);
    try {
      await leaveSession();
      navigate("/");
    } finally {
      setLeaving(false);
    }
  };

  const doCancel = async () => {
    setDialog(null);
    await cancelTransfer();
  };

  const handleSave = async (file: FileProgress) => {
    setSavingId(file.fileId);
    setSaveError(null);
    try {
      const outcome = await saveReceivedFile(file.fileId, file.name);
      if (outcome === "saved") {
        setSavedIds((previous) => {
          const next = new Set(previous);
          next.add(file.fileId);
          return next;
        });
      }
    } catch (error) {
      setSaveError(errorMessage(error, "Could not save the file. Please try again."));
    } finally {
      setSavingId(null);
    }
  };

  const handleSaveAll = async () => {
    if (verifiedFiles.length === 0) return;
    setSaveAllBusy(true);
    setSaveError(null);
    try {
      const items = verifiedFiles.map((file) => ({ fileId: file.fileId, name: file.name }));
      const result = await saveAllReceivedFiles(items);
      if (result.saved > 0) {
        setSavedIds((previous) => {
          const next = new Set(previous);
          for (const item of items) next.add(item.fileId);
          return next;
        });
      }
    } catch (error) {
      setSaveError(errorMessage(error, "Could not save the files. Please try again."));
    } finally {
      setSaveAllBusy(false);
    }
  };

  const doClearReceived = async () => {
    setDialog(null);
    setSaveError(null);
    try {
      await clearReceivedTransfer();
      setSavedIds(new Set());
    } catch {
      // clearReceivedTransfer already records the error in the store.
    }
  };

  const handleDone = () => {
    if (unsavedCount > 0) setDialog("clear");
    else void doClearReceived();
  };

  const handleRetry = (fileId: string) => {
    void retryFailedFile(fileId);
  };

  /* ─────────────────────────── Shared pieces ─────────────────────────── */

  const anyAcceptedOnReceiver = transfer.files.some((file) => file.status !== "pending-accept");

  const header = (
    <Card className="p-3.5 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <PeerAvatar peer={other} />
          <div className="min-w-0">
            <p className="text-[0.65rem] font-semibold uppercase tracking-[0.2em] text-faint">
              {role === "sender" ? "Sending to" : "Receiving from"}
            </p>
            <p className="truncate font-display text-base font-semibold tracking-tight text-fg">
              {other.displayName}
            </p>
            <p className="truncate text-xs text-faint">{deviceSummary(other)}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ConnectionBadge connection={connection} signaling={signaling} />
          <Button variant="ghost" size="sm" onClick={requestLeave} disabled={leaving}>
            Leave
          </Button>
        </div>
      </div>
    </Card>
  );

  const transferErrorNotice = transferError && (
    <Notice
      tone="danger"
      icon={<IconAlert />}
      action={
        <button
          type="button"
          className="text-xs font-medium underline underline-offset-2"
          onClick={dismissTransferError}
        >
          Dismiss
        </button>
      }
    >
      {transferError}
    </Notice>
  );

  const retryHandler = transfer.canRetry ? handleRetry : undefined;
  const retryLabel = role === "receiver" ? "Request resend" : "Retry";

  let body: ReactNode;

  /* ─────────────────────────── Sender views ─────────────────────────── */

  if (role === "sender") {
    if (status === "idle") {
      body = (
        <>
          <Card className="card-sheen overflow-hidden p-5 sm:p-8">
            <div
              className="pointer-events-none absolute -right-24 -top-28 h-64 w-64 rounded-full bg-accent/10 blur-3xl"
              aria-hidden="true"
            />
            <div className="relative flex items-start gap-4">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-accent/30 bg-[linear-gradient(160deg,var(--c-accent-soft),transparent)] text-2xl text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
                <IconUpload />
              </span>
              <div>
                <h1 className="font-display text-2xl font-semibold tracking-tight text-fg sm:text-[1.75rem]">
                  Send files to {other.displayName}
                </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">
                  Pick files or a folder. {other.displayName} reviews them first and nothing is
                  transferred until they accept.
                </p>
              </div>
            </div>

            {!connection.channelOpen && (
              <Notice tone="info" icon={<Spinner className="h-4 w-4" />} className="relative mt-5">
                Setting up the encrypted connection to {other.displayName}… You can already choose
                files; they will be sent as soon as the channel is ready.
              </Notice>
            )}

            <div className="relative mt-6">
              <FileDropzone limits={limits} onFiles={(files) => void startSendingFiles(files)} />
            </div>
          </Card>

          <Card className="p-5 sm:p-7">
            <h2 className="font-display text-base font-semibold tracking-tight text-fg">
              What happens next
            </h2>
            <ol className="mt-4 grid gap-3 sm:grid-cols-3">
              {[
                {
                  icon: <IconShield />,
                  title: "Checksums first",
                  text: "Your browser computes a SHA-256 hash for every file so the receiver can verify every byte.",
                },
                {
                  icon: <IconLock />,
                  title: "Explicit approval",
                  text: `${other.displayName} sees the file list and must accept before any file data is sent.`,
                },
                {
                  icon: <IconZap />,
                  title: "Direct & encrypted",
                  text: "Files stream over an encrypted WebRTC data channel. They never pass through the signaling server.",
                },
              ].map((step, index) => (
                <li
                  key={step.title}
                  className="rounded-2xl border border-line bg-surface-2/40 p-4 transition-colors hover:border-line-strong"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-accent/20 bg-accent-soft text-base text-accent">
                      {step.icon}
                    </span>
                    <span className="text-[0.62rem] font-semibold uppercase tracking-[0.18em] text-faint">
                      Step {index + 1}
                    </span>
                  </div>
                  <p className="mt-3 text-sm font-medium text-fg">{step.title}</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted">{step.text}</p>
                </li>
              ))}
            </ol>
          </Card>
        </>
      );
    } else if (status === "hashing") {
      body = (
        <>
          <Card className="card-sheen p-5 sm:p-8">
            <div className="flex items-start gap-4">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-violet/25 bg-violet/10 text-2xl text-violet">
                <Spinner className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="font-display text-2xl font-semibold tracking-tight text-fg">
                  Preparing your files…
                </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">
                  Computing SHA-256 checksums locally. Large files can take a moment — nothing has
                  been sent yet.
                </p>
              </div>
            </div>
            <div className="mt-6">
              <ProgressBar value={null} indeterminate label="Preparing files" />
            </div>
            <div className="mt-6 flex justify-end">
              <Button variant="secondary" onClick={() => setDialog("cancel")}>
                Cancel
              </Button>
            </div>
          </Card>
          <FileListCard transfer={transfer} title="Selected files" />
        </>
      );
    } else if (status === "awaiting-accept" || status === "connecting") {
      body = (
        <>
          <Card className="card-sheen p-5 sm:p-8">
            <div className="flex items-start gap-4">
              <span
                className={cx(
                  "flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border text-2xl",
                  status === "awaiting-accept"
                    ? "border-warn/25 bg-warn/10 text-warn"
                    : "border-accent/25 bg-accent-soft text-accent",
                )}
              >
                {status === "awaiting-accept" ? (
                  <IconShield />
                ) : (
                  <Spinner className="h-5 w-5" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="font-display text-2xl font-semibold tracking-tight text-fg">
                  {status === "awaiting-accept"
                    ? `Waiting for ${other.displayName} to accept`
                    : `Connecting to ${other.displayName}…`}
                </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">
                  {status === "awaiting-accept"
                    ? `${other.displayName} can see the list below and must approve it before any file data is sent.`
                    : "Your files are ready. The request will be delivered as soon as the encrypted connection is established."}
                </p>
              </div>
            </div>
            <div className="mt-6 flex justify-end">
              <Button variant="secondary" onClick={() => setDialog("cancel")}>
                Cancel transfer
              </Button>
            </div>
          </Card>
          <FileListCard transfer={transfer} title="Files to send" />
        </>
      );
    } else if (status === "transferring" || status === "verifying" || status === "paused" || status === "reconnecting") {
      const percent = percentOf(transfer.bytesTransferred, transfer.totalBytes);
      const remaining = Math.max(0, transfer.totalBytes - transfer.bytesTransferred);
      const eta = metrics.speedBytesPerSec !== null ? formatEta(remaining, metrics.speedBytesPerSec) : null;
      const verifying = status === "verifying";
      body = (
        <>
          <Card className="card-sheen p-5 sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-5">
              <div className="flex min-w-0 items-start gap-4">
                <span
                  className={cx(
                    "flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border text-2xl",
                    verifying
                      ? "border-violet/25 bg-violet/10 text-violet"
                      : "border-accent/25 bg-accent-soft text-accent",
                  )}
                >
                  {verifying ? <Spinner className="h-5 w-5" /> : <IconUpload />}
                </span>
                <div className="min-w-0">
                  <h1 className="font-display text-2xl font-semibold tracking-tight text-fg">
                    {verifying
                      ? "Verifying files…"
                      : status === "paused"
                        ? "Transfer paused"
                        : status === "reconnecting"
                          ? "Reconnecting…"
                          : `Sending to ${other.displayName}`}
                  </h1>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted">
                    {verifying
                      ? `${other.displayName} is checking each file's SHA-256 checksum.`
                      : status === "paused"
                        ? "Both devices have paused the transfer. Resume when you are ready."
                        : status === "reconnecting"
                          ? "The connection dropped. Progress is kept and the transfer resumes automatically."
                          : `${other.displayName} is receiving your files.`}
                  </p>
                </div>
              </div>
              <div className="text-right">
                <p className="text-gradient-accent font-display text-4xl font-semibold tabular-nums tracking-tight sm:text-5xl">
                  {Math.floor(percent)}%
                </p>
                <p className="mt-1 text-xs text-muted tabular-nums">
                  {formatBytes(transfer.bytesTransferred)} of {formatBytes(transfer.totalBytes)}
                </p>
              </div>
            </div>

            {status === "reconnecting" && (
              <Notice tone="warn" icon={<IconRetry />} className="mt-4">
                Connection to {other.displayName} was interrupted. Reconnecting automatically — no
                action needed.
              </Notice>
            )}

            <div className="mt-6">
              <ProgressBar value={percent} className="h-2.5" label="Transfer progress" />
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                {status === "transferring" && metrics.speedBytesPerSec !== null ? (
                  <>
                    <span className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface-2/50 px-3 py-2 tabular-nums">
                      Speed{" "}
                      <span className="font-semibold text-fg">{formatSpeed(metrics.speedBytesPerSec)}</span>
                    </span>
                    <span className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface-2/50 px-3 py-2 tabular-nums">
                      Time left <span className="font-semibold text-fg">{eta ?? "—"}</span>
                    </span>
                  </>
                ) : (
                  <span className="text-faint">
                    {verifying
                      ? "Speed and time left are not shown during verification."
                      : status === "paused"
                        ? "Speed and time left are paused."
                        : "Measuring speed…"}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!verifying && status !== "reconnecting" && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={status === "paused" ? <IconPlay /> : <IconPause />}
                    onClick={status === "paused" ? resumeTransfer : pauseTransfer}
                  >
                    {status === "paused" ? "Resume" : "Pause"}
                  </Button>
                )}
                <Button variant="danger" size="sm" onClick={() => setDialog("cancel")}>
                  Cancel
                </Button>
              </div>
            </div>
          </Card>
          <FileListCard
            transfer={transfer}
            title="Sending"
            onRetry={retryHandler}
            retryLabel={retryLabel}
          />
        </>
      );
    } else if (status === "completed") {
      body = (
        <>
          <Card className="card-sheen overflow-hidden p-6 sm:p-10">
            <div className="pointer-events-none absolute -top-24 left-1/2 h-64 w-64 -translate-x-1/2 rounded-full bg-accent/12 blur-3xl" aria-hidden="true" />
            <div className="relative flex flex-col items-center text-center">
              <SuccessIcon />
              <Badge tone="ok" className="mt-5">
                Verified by {other.displayName}
              </Badge>
              <h1 className="mt-3 font-display text-2xl font-semibold tracking-tight text-fg sm:text-3xl">
                All files sent
              </h1>
              <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">
                {transfer.files.length} {transfer.files.length === 1 ? "file" : "files"} (
                {formatBytes(transfer.totalBytes)}) reached {other.displayName} and passed SHA-256
                verification on the receiving device.
              </p>
              <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
                <Button variant="primary" icon={<IconUpload />} onClick={prepareNewTransfer}>
                  Send more files
                </Button>
                <Button variant="secondary" onClick={requestLeave}>
                  Finish &amp; leave
                </Button>
              </div>
            </div>
          </Card>
          <FileListCard transfer={transfer} title="Sent files" />
        </>
      );
    } else {
      // failed | canceled | rejected
      const title =
        status === "rejected"
          ? "Transfer declined"
          : status === "canceled"
            ? "Transfer canceled"
            : "The transfer didn't finish";
      const description =
        transfer.error ??
        (status === "rejected"
          ? `${other.displayName} declined this transfer. No file data was sent.`
          : status === "canceled"
            ? "The transfer was canceled. No files were saved on the other device."
            : "Something went wrong while sending. You can retry the failed files or choose them again.");
      body = (
        <>
          <Card className="card-sheen p-6 sm:p-8">
            <div className="flex items-start gap-4">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-danger/25 bg-danger-soft text-2xl text-danger">
                <IconAlert />
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="font-display text-2xl font-semibold tracking-tight text-fg">{title}</h1>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">{description}</p>
                {transfer.files.some((file) => file.status === "failed") && transfer.canRetry && (
                  <p className="mt-2 text-xs text-faint">
                    Retry a failed file below, or choose your files again to start over.
                  </p>
                )}
                <div className="mt-6 flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    icon={<IconUpload />}
                    onClick={prepareNewTransfer}
                  >
                    Choose different files
                  </Button>
                  <Button variant="secondary" onClick={requestLeave}>
                    Leave session
                  </Button>
                </div>
              </div>
            </div>
          </Card>
          <FileListCard
            transfer={transfer}
            title="Files"
            onRetry={retryHandler}
            retryLabel={retryLabel}
          />
        </>
      );
    }
  } else {
    /* ─────────────────────────── Receiver views ─────────────────────────── */

    const showIncoming =
      status === "incoming" || (status === "reconnecting" && !anyAcceptedOnReceiver);
    const showActive =
      status === "transferring" || status === "verifying" || status === "paused" || (status === "reconnecting" && anyAcceptedOnReceiver);

    if (status === "idle" || (status === "reconnecting" && transfer.files.length === 0)) {
      body = (
        <Card className="card-sheen overflow-hidden p-6 sm:p-12">
          <div
            className="pointer-events-none absolute -top-28 left-1/2 h-64 w-64 -translate-x-1/2 rounded-full bg-accent/10 blur-3xl"
            aria-hidden="true"
          />
          <div className="relative flex flex-col items-center text-center">
            <div className="pulse-rings flex h-20 w-20 items-center justify-center rounded-3xl border border-accent/30 bg-[linear-gradient(160deg,var(--c-accent-soft),color-mix(in_srgb,var(--c-violet)_14%,transparent))] text-3xl text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]">
              <IconDownload />
            </div>
            <p className="mt-7 text-[0.68rem] font-semibold uppercase tracking-[0.2em] text-faint">
              Ready to receive
            </p>
            <h1 className="mt-1.5 font-display text-2xl font-semibold tracking-tight text-fg sm:text-[1.7rem]">
              {status === "reconnecting" || !connection.channelOpen || peerOffline
                ? `Waiting for ${other.displayName} to reconnect`
                : `Waiting for ${other.displayName} to choose files`}
            </h1>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">
              Keep this page open. When {other.displayName} selects files, you will see the list here
              and can review it before anything is transferred.
            </p>
            {transfer.error && (
              <Notice tone="info" icon={<IconInfo />} className="mt-5 max-w-lg text-left">
                {transfer.error}
              </Notice>
            )}
            {!transfer.error && peerOffline && (
              <Notice tone="warn" icon={<IconAlert />} className="mt-5 max-w-lg text-left">
                {other.displayName} went offline. The session stays open for a short while — the
                connection will resume automatically when they return.
              </Notice>
            )}
          </div>
        </Card>
      );
    } else if (showIncoming) {
      const reconnectingNow = status === "reconnecting";
      body = (
        <>
          <Card className="card-sheen overflow-hidden p-5 sm:p-8">
            <div
              className="pointer-events-none absolute -right-24 -top-28 h-64 w-64 rounded-full bg-violet/12 blur-3xl"
              aria-hidden="true"
            />
            <div className="relative flex flex-wrap items-start justify-between gap-4">
              <div className="flex min-w-0 items-start gap-4">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-violet/30 bg-violet/10 text-2xl text-violet shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
                  <IconDownload />
                </span>
                <div className="min-w-0">
                  <Badge tone="violet">Incoming transfer</Badge>
                  <h1 className="mt-2.5 font-display text-2xl font-semibold tracking-tight text-fg">
                    {other.displayName} wants to send you {transfer.files.length}{" "}
                    {transfer.files.length === 1 ? "file" : "files"}
                  </h1>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted">
                    Total size {formatBytes(transfer.totalBytes)}. Review the list below, then accept
                    to start receiving. Nothing is transferred until you accept.
                  </p>
                </div>
              </div>
            </div>

            {reconnectingNow && (
              <Notice tone="warn" icon={<IconRetry />} className="mt-4">
                The connection to {other.displayName} dropped. You can accept now — the transfer
                starts as soon as the connection is back.
              </Notice>
            )}

            <Notice tone="info" icon={<IconShield />} className="mt-4">
              Files are stored temporarily in this browser as they arrive and checked against the
              sender&apos;s SHA-256 checksums. You choose where to save them after verification.
            </Notice>

            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={rejectIncomingTransfer}>
                Decline
              </Button>
              <Button
                variant="primary"
                icon={<IconCheck />}
                onClick={() => void acceptIncomingTransfer()}
              >
                Accept &amp; receive
              </Button>
            </div>
          </Card>
          <FileListCard transfer={transfer} title="Files offered" />
        </>
      );
    } else if (showActive) {
      const percent = percentOf(transfer.bytesTransferred, transfer.totalBytes);
      const remaining = Math.max(0, transfer.totalBytes - transfer.bytesTransferred);
      const eta = metrics.speedBytesPerSec !== null ? formatEta(remaining, metrics.speedBytesPerSec) : null;
      const verifying = status === "verifying";
      body = (
        <>
          <Card className="card-sheen p-5 sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-5">
              <div className="flex min-w-0 items-start gap-4">
                <span
                  className={cx(
                    "flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border text-2xl",
                    verifying
                      ? "border-violet/25 bg-violet/10 text-violet"
                      : "border-accent/25 bg-accent-soft text-accent",
                  )}
                >
                  {verifying ? <Spinner className="h-5 w-5" /> : <IconDownload />}
                </span>
                <div className="min-w-0">
                  <h1 className="font-display text-2xl font-semibold tracking-tight text-fg">
                    {verifying
                      ? "Verifying files…"
                      : status === "paused"
                        ? "Transfer paused"
                        : status === "reconnecting"
                          ? "Reconnecting…"
                          : `Receiving from ${other.displayName}`}
                  </h1>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted">
                    {verifying
                      ? "Checking each file's SHA-256 checksum against the sender's manifest."
                      : status === "paused"
                        ? "Both devices have paused the transfer. Resume when you are ready."
                        : status === "reconnecting"
                          ? "The connection dropped. Files received so far are kept in browser storage."
                          : "Saving incoming data to temporary browser storage."}
                  </p>
                </div>
              </div>
              <div className="text-right">
                <p className="text-gradient-accent font-display text-4xl font-semibold tabular-nums tracking-tight sm:text-5xl">
                  {Math.floor(percent)}%
                </p>
                <p className="mt-1 text-xs text-muted tabular-nums">
                  {formatBytes(transfer.bytesTransferred)} of {formatBytes(transfer.totalBytes)}
                </p>
              </div>
            </div>

            {status === "reconnecting" && (
              <Notice tone="warn" icon={<IconRetry />} className="mt-4">
                Connection to {other.displayName} was interrupted. Reconnecting automatically — your
                progress is kept.
              </Notice>
            )}

            <div className="mt-6">
              <ProgressBar value={percent} className="h-2.5" label="Transfer progress" />
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                {status === "transferring" && metrics.speedBytesPerSec !== null ? (
                  <>
                    <span className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface-2/50 px-3 py-2 tabular-nums">
                      Speed{" "}
                      <span className="font-semibold text-fg">{formatSpeed(metrics.speedBytesPerSec)}</span>
                    </span>
                    <span className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface-2/50 px-3 py-2 tabular-nums">
                      Time left <span className="font-semibold text-fg">{eta ?? "—"}</span>
                    </span>
                  </>
                ) : (
                  <span className="text-faint">
                    {verifying
                      ? "Speed and time left are not shown during verification."
                      : status === "paused"
                        ? "Speed and time left are paused."
                        : "Measuring speed…"}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!verifying && status !== "reconnecting" && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={status === "paused" ? <IconPlay /> : <IconPause />}
                    onClick={status === "paused" ? resumeTransfer : pauseTransfer}
                  >
                    {status === "paused" ? "Resume" : "Pause"}
                  </Button>
                )}
                <Button variant="danger" size="sm" onClick={() => setDialog("cancel")}>
                  Cancel
                </Button>
              </div>
            </div>
          </Card>
          <FileListCard
            transfer={transfer}
            title="Receiving"
            onRetry={retryHandler}
            retryLabel={retryLabel}
          />
        </>
      );
    } else if (status === "completed") {
      body = (
        <>
          <Card className="card-sheen overflow-hidden p-6 sm:p-10">
            <div
              className="pointer-events-none absolute -top-24 left-1/2 h-64 w-64 -translate-x-1/2 rounded-full bg-accent/12 blur-3xl"
              aria-hidden="true"
            />
            <div className="relative flex flex-col items-center text-center">
              <SuccessIcon />
              <Badge tone="ok" className="mt-5">
                SHA-256 verified
              </Badge>
              <h1 className="mt-3 font-display text-2xl font-semibold tracking-tight text-fg sm:text-3xl">
                {transfer.files.length === 1
                  ? "Your file is ready"
                  : `Your ${transfer.files.length} files are ready`}
              </h1>
              <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">
                {formatBytes(transfer.totalBytes)} received from {other.displayName}. Every file
                matched its SHA-256 checksum.
              </p>

              {unsavedCount > 0 ? (
                <Notice tone="warn" icon={<IconAlert />} className="mt-5 max-w-lg text-left">
                  Files are kept in this browser&apos;s temporary storage until you save them. Save
                  them before leaving this page — leaving removes any copies you have not saved.
                </Notice>
              ) : (
                <Notice tone="ok" icon={<IconCheckCircle />} className="mt-5 max-w-lg text-left">
                  {isFsa
                    ? "All files have been saved. You can remove the temporary copies now."
                    : "All files have been handed to your browser's downloads. You can remove the temporary copies now."}
                </Notice>
              )}

              {saveError && (
                <Notice tone="danger" icon={<IconAlert />} className="mt-4 max-w-lg text-left">
                  {saveError}
                </Notice>
              )}

              <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
                <Button
                  variant="primary"
                  icon={<IconDownload />}
                  loading={saveAllBusy}
                  disabled={savingId !== null || verifiedFiles.length === 0}
                  onClick={() => void handleSaveAll()}
                >
                  {isDirPicker
                    ? "Save all to folder…"
                    : isFsa
                      ? "Save all"
                      : `Download all (${verifiedFiles.length})`}
                </Button>
                <Button
                  variant="secondary"
                  icon={<IconTrash />}
                  disabled={saveAllBusy || savingId !== null}
                  onClick={handleDone}
                >
                  Done — remove copies
                </Button>
              </div>
              <p className="mt-3 text-xs text-faint">
                {isDirPicker
                  ? "You choose a destination folder once. Files are written directly from browser storage, never through a server."
                  : isFsa
                    ? "Each file opens a save dialog so you can choose where it goes."
                    : "Your browser downloads the files one by one. Large files may take a moment to appear in your Downloads folder."}
              </p>
            </div>
          </Card>
          <FileListCard
            transfer={transfer}
            title="Received files"
            renderTrailing={(file) => {
              if (savedIds.has(file.fileId)) {
                return (
                  <span className="inline-flex items-center gap-1 rounded-full border border-ok/25 bg-accent-soft px-2.5 py-1 text-xs font-medium text-ok">
                    <IconCheck className="text-sm" />
                    {isFsa ? "Saved" : "Downloaded"}
                  </span>
                );
              }
              return (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<IconDownload />}
                  loading={savingId === file.fileId}
                  disabled={saveAllBusy || (savingId !== null && savingId !== file.fileId)}
                  onClick={() => void handleSave(file)}
                >
                  {isFsa ? "Save" : "Download"}
                </Button>
              );
            }}
          />
        </>
      );
    } else if (status === "failed") {
      body = (
        <>
          <Card className="card-sheen p-6 sm:p-8">
            <div className="flex items-start gap-4">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-danger/25 bg-danger-soft text-2xl text-danger">
                <IconAlert />
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="font-display text-2xl font-semibold tracking-tight text-fg">
                  The transfer didn&apos;t finish
                </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">
                  {transfer.error ??
                    "Something went wrong while receiving. Retry the failed files below — already received data is kept."}
                </p>
                <div className="mt-6 flex flex-wrap gap-2">
                  <Button variant="secondary" icon={<IconTrash />} onClick={() => void doCancel()}>
                    Discard transfer
                  </Button>
                </div>
              </div>
            </div>
          </Card>
          <FileListCard
            transfer={transfer}
            title="Files"
            onRetry={retryHandler}
            retryLabel={retryLabel}
          />
        </>
      );
    } else {
      // canceled | rejected
      const title = status === "rejected" ? "Transfer declined" : "Transfer canceled";
      const description =
        status === "rejected"
          ? transfer.error ?? "You declined this transfer. No data was received."
          : transfer.error ?? "The transfer was canceled. Partial data was removed from this browser.";
      body = (
        <Card className="card-sheen p-6 sm:p-10">
          <div className="flex flex-col items-center text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface-2 text-2xl text-muted">
              {status === "rejected" ? <IconShield /> : <IconAlert />}
            </span>
            <h1 className="mt-4 font-display text-2xl font-semibold tracking-tight text-fg">{title}</h1>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">{description}</p>
            <p className="mt-4 flex items-center gap-2 text-xs text-faint">
              <Spinner className="h-3.5 w-3.5" />
              Waiting for {other.displayName} to send something else…
            </p>
          </div>
        </Card>
      );
    }
  }

  /* ─────────────────────────── Dialog copy ─────────────────────────── */

  let dialogNode: ReactNode = null;
  if (dialog === "leave") {
    const unsaved = role === "receiver" && status === "completed" && unsavedCount > 0;
    dialogNode = (
      <ConfirmDialog
        open
        title={unsaved ? "Leave without saving?" : "Leave this session?"}
        description={
          unsaved
            ? `You have ${unsavedCount} ${unsavedCount === 1 ? "file" : "files"} that ${
                unsavedCount === 1 ? "has" : "have"
              } not been saved yet. Received files live only in this browser's temporary storage — leaving now removes the copies you have not saved.`
            : "The connection will close and the session will end on both devices. An active transfer will be canceled."
        }
        confirmLabel={unsaved ? "Leave & discard" : "Leave session"}
        busy={leaving}
        onConfirm={() => void doLeave()}
        onCancel={() => setDialog(null)}
      />
    );
  } else if (dialog === "cancel") {
    dialogNode = (
      <ConfirmDialog
        open
        title="Cancel this transfer?"
        description="The transfer stops on both devices. Partial data on the receiving device is removed. This cannot be undone."
        confirmLabel="Cancel transfer"
        cancelLabel="Keep transferring"
        onConfirm={() => void doCancel()}
        onCancel={() => setDialog(null)}
      />
    );
  } else if (dialog === "clear") {
    dialogNode = (
      <ConfirmDialog
        open
        title="Remove received copies?"
        description={`You have ${unsavedCount} ${unsavedCount === 1 ? "file" : "files"} that ${
          unsavedCount === 1 ? "has" : "have"
        } not been saved yet. Removing the copies discards them from this browser's storage permanently.`}
        confirmLabel="Remove copies"
        cancelLabel="Keep files"
        onConfirm={() => void doClearReceived()}
        onCancel={() => setDialog(null)}
      />
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      {header}
      {transferErrorNotice}
      {body}
      {dialogNode}
    </div>
  );
}
