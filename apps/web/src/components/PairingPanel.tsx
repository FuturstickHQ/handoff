import { useEffect, useMemo, useRef, useState } from "react";
import { buildPairingUrl, formatPairingCode } from "@fosi-drop/protocol";
import type { PublicPeer } from "@fosi-drop/protocol";
import { formatCountdown } from "@fosi-drop/shared";
import { copyText } from "../lib/clipboard";
import { renderQrDataUrl } from "../lib/qr";
import { useCountdown } from "../hooks/useCountdown";
import { decideJoin, useSessionStore } from "../stores/sessionStore";
import {
  IconAlert,
  IconCamera,
  IconCheck,
  IconClock,
  IconCopy,
  IconDevices,
  IconLink,
  IconQr,
  IconShield,
} from "./icons";
import { Badge, Button, Card, Notice, Spinner, cx } from "./ui";

function deviceSummary(peer: PublicPeer): string {
  const parts: string[] = [];
  if (peer.device.browser) parts.push(peer.device.browser);
  if (peer.device.os) parts.push(peer.device.os);
  if (peer.device.deviceType && peer.device.deviceType !== "unknown") {
    parts.push(peer.device.deviceType);
  }
  return parts.length > 0 ? parts.join(" · ") : "Unknown device";
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const onCopy = async () => {
    const ok = await copyText(value);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={() => void onCopy()}
      icon={copied ? <IconCheck className="text-ok" /> : <IconCopy />}
      aria-label={label}
    >
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}

export function PairingPanel() {
  const session = useSessionStore((state) => state.session);
  const selfPeerId = useSessionStore((state) => state.selfPeerId);
  const pairing = useSessionStore((state) => state.pairing);
  const busy = useSessionStore((state) => state.busy);
  const error = useSessionStore((state) => state.error);
  const self = selfPeerId && session ? session.peers.find((peer) => peer.id === selfPeerId) ?? null : null;
  const other = selfPeerId && session ? session.peers.find((peer) => peer.id !== selfPeerId) ?? null : null;

  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState(false);
  const [declinedPeer, setDeclinedPeer] = useState<string | null>(null);
  const previousPendingRef = useRef<string | null>(null);
  const remaining = useCountdown(pairing?.expiresAt ?? null);

  const pairingUrl = useMemo(() => {
    if (!pairing?.token) return "";
    return buildPairingUrl(window.location.origin, pairing.token);
  }, [pairing?.token]);

  useEffect(() => {
    let cancelled = false;
    if (!pairingUrl) {
      setQrUrl(null);
      return;
    }
    setQrError(false);
    renderQrDataUrl(pairingUrl)
      .then((url) => {
        if (!cancelled) setQrUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [pairingUrl]);

  // Track when a pending request disappears without pairing (the joiner left
  // or was rejected) to show a brief, non-alarming notice.
  useEffect(() => {
    if (!session) return;
    if (session.status === "pending" && other) {
      previousPendingRef.current = other.id;
      setDeclinedPeer(null);
    } else if (session.status === "waiting" && previousPendingRef.current) {
      setDeclinedPeer(previousPendingRef.current);
      previousPendingRef.current = null;
    }
  }, [session, other]);

  if (!session || !self || !self.isHost) return null;

  const intent = session.intent;
  const isPending = session.status === "pending" && other !== null;

  /* ───────────── Pending approval ───────────── */
  if (isPending && other) {
    const joinerRole = other.role;
    return (
      <Card className="animate-fade-up mx-auto w-full max-w-xl p-6 sm:p-8">
        <div className="flex items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-violet/25 bg-violet/10 text-xl text-violet">
            <IconDevices />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-faint">
              Connection request
            </p>
            <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-fg">
              {other.displayName} wants to connect
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">
              {joinerRole === "sender"
                ? "This device wants to send you files. Nothing is transferred until you accept, and you will see every file before saving."
                : "This device is ready to receive files from you. Approve to open a direct, encrypted connection."}
            </p>
          </div>
        </div>

        <div className="mt-6 rounded-2xl border border-line bg-surface-2/60 p-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="text-sm font-medium text-fg">{other.displayName}</span>
            <Badge tone="neutral">{deviceSummary(other)}</Badge>
            <Badge tone={joinerRole === "sender" ? "violet" : "accent"}>
              {joinerRole === "sender" ? "Wants to send" : "Will receive"}
            </Badge>
          </div>
          <p className="mt-2 text-xs text-faint">
            Only approve if you recognise this device and are expecting it. Anyone with your code can
            request to connect.
          </p>
        </div>

        {error && (
          <Notice tone="danger" icon={<IconAlert />} className="mt-4">
            {error}
          </Notice>
        )}

        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => other && void decideJoin(other.id, "reject")}
          >
            Decline
          </Button>
          <Button
            variant="primary"
            loading={busy}
            icon={<IconShield />}
            onClick={() => other && void decideJoin(other.id, "approve")}
          >
            Approve &amp; connect
          </Button>
        </div>
      </Card>
    );
  }

  /* ───────────── Waiting for a device ───────────── */
  const expiresSoon = remaining > 0 && remaining < 60_000;
  const expired = pairing !== null && remaining <= 0;

  return (
    <Card className="animate-fade-up mx-auto w-full max-w-3xl overflow-hidden">
      <div className="grid gap-0 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        {/* QR column */}
        <div className="flex flex-col items-center justify-center gap-4 border-b border-line bg-surface-2/40 p-6 sm:p-8 md:border-b-0 md:border-r">
          {qrUrl ? (
            <div className="qr-frame w-full max-w-[248px]">
              <img src={qrUrl} alt="Pairing QR code — scan with the other device" width={640} height={640} />
            </div>
          ) : (
            <div className="qr-frame flex aspect-square w-full max-w-[248px] items-center justify-center">
              {qrError ? (
                <div className="px-4 text-center text-sm text-muted">
                  <IconQr className="mx-auto mb-2 text-2xl text-faint" />
                  QR code unavailable. Share the code instead.
                </div>
              ) : (
                <Spinner className="h-6 w-6 text-faint" />
              )}
            </div>
          )}
          <p className="flex items-center gap-1.5 text-center text-xs text-faint">
            <IconCamera className="text-sm" />
            Scan with the other device&apos;s camera
          </p>
        </div>

        {/* Code + instructions column */}
        <div className="p-6 sm:p-8">
          <Badge tone="accent" dot>
            {intent === "send" ? "Sending files" : "Receiving files"}
          </Badge>
          <h1 className="mt-3 font-display text-2xl font-semibold tracking-tight text-fg sm:text-[1.7rem]">
            {intent === "send" ? "Waiting for the receiving device" : "Waiting for the sending device"}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            {intent === "send"
              ? "On the other device, open FOSI Drop and join this session by scanning the QR code or entering the code below."
              : "On the other device, open FOSI Drop, choose Send files, and join this session by scanning the QR code or entering the code below."}
          </p>

          {pairing ? (
            <>
              <div className="mt-6">
                <p className="text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-faint">
                  Pairing code
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <code
                    className="rounded-2xl border border-line-strong bg-surface-2 px-4 py-2.5 font-mono text-[1.65rem] font-semibold tracking-[0.18em] text-fg sm:text-[1.9rem]"
                    data-testid="pairing-code"
                  >
                    {formatPairingCode(pairing.code)}
                  </code>
                  <CopyButton value={pairing.code} label="Copy pairing code" />
                </div>
                <p className="mt-2 text-xs text-faint">
                  Enter it on the other device at <span className="font-mono text-muted">/join</span>.
                </p>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1 rounded-xl border border-line bg-surface-2/60 px-3 py-2">
                  <p className="truncate font-mono text-xs text-muted" title={pairingUrl}>
                    {pairingUrl}
                  </p>
                </div>
                <CopyButton value={pairingUrl} label="Copy pairing link" />
              </div>
              <p className="mt-1.5 flex items-start gap-1.5 text-xs text-faint">
                <IconLink className="mt-0.5 shrink-0" />
                The secret is in the link fragment, so it is never sent to the web server.
              </p>

              <div
                className={cx(
                  "mt-5 inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium",
                  expired
                    ? "border-danger/25 bg-danger-soft text-danger"
                    : expiresSoon
                      ? "border-warn/25 bg-warn/10 text-warn"
                      : "border-line bg-surface-2/60 text-muted",
                )}
              >
                <IconClock className="text-sm" />
                {expired ? (
                  "Code expired"
                ) : (
                  <span>
                    Code expires in <span className="tabular-nums">{formatCountdown(remaining)}</span>
                  </span>
                )}
              </div>
            </>
          ) : (
            <Notice tone="warn" icon={<IconAlert />} className="mt-6">
              The pairing details are not available on this device anymore. Create a new session to
              continue.
            </Notice>
          )}

          {declinedPeer && (
            <Notice tone="info" className="mt-4">
              The connection request was declined. You can still wait for another device, or create a
              new code.
            </Notice>
          )}

          {error && (
            <Notice tone="danger" icon={<IconAlert />} className="mt-4">
              {error}
            </Notice>
          )}

          <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-faint">
            <span className="inline-flex items-center gap-1.5">
              <IconShield className="text-sm text-ok" />
              End-to-end encrypted
            </span>
            <span>1:1 session · no account needed</span>
          </div>
        </div>
      </div>
    </Card>
  );
}

export { deviceSummary };
