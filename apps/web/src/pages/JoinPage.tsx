import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { isValidPairingCode, normalizePairingCode, parsePairingQr } from "@fosi-drop/protocol";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { useQrScanner } from "../hooks/useQrScanner";
import { deviceSummary } from "../components/PairingPanel";
import {
  IconAlert,
  IconArrowLeft,
  IconArrowRight,
  IconCamera,
  IconCheckCircle,
  IconDevices,
  IconQr,
  IconShield,
  IconX,
} from "../components/icons";
import { Button, Card, Notice, Spinner } from "../components/ui";
import {
  clearNotices,
  joinSession,
  leaveSession,
  selfPeerFrom,
  useSessionStore,
} from "../stores/sessionStore";

export function JoinPage() {
  useDocumentTitle("Join a session · Handoff");
  const [searchParams] = useSearchParams();
  const token = searchParams.get("t");
  const navigate = useNavigate();

  const phase = useSessionStore((state) => state.phase);
  const session = useSessionStore((state) => state.session);
  const selfPeerId = useSessionStore((state) => state.selfPeerId);
  const busy = useSessionStore((state) => state.busy);
  const error = useSessionStore((state) => state.error);
  const endReason = useSessionStore((state) => state.endReason);
  const signaling = useSessionStore((state) => state.signaling);
  const peerOffline = useSessionStore((state) => state.peerOffline);

  const self = session && selfPeerId ? session.peers.find((peer) => peer.id === selfPeerId) ?? null : null;
  const host = session && selfPeerId ? session.peers.find((peer) => peer.id !== selfPeerId) ?? null : null;

  const [code, setCode] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [joining, setJoining] = useState(false);
  const attemptedTokenRef = useRef<string | null>(null);
  const tokenFlow = token !== null && attemptedTokenRef.current === token;

  const submitCredential = async (credential: { kind: "token" | "code"; value: string }) => {
    setJoining(true);
    setFormError(null);
    try {
      await joinSession(credential);
    } finally {
      setJoining(false);
    }
  };

  const {
    videoRef,
    status: scannerStatus,
    error: scannerError,
    start: startScanner,
    stop: stopScanner,
  } = useQrScanner((text) => {
    const parsed = parsePairingQr(text);
    if (!parsed) {
      setScanError(
        "That QR code isn't a Handoff pairing code. Ask the other device to show its Handoff QR code, or type the 6-character code.",
      );
      return;
    }
    setScanError(null);
    void submitCredential(parsed);
  });

  // Auto-join when arriving from a QR code (/#/join?t=<token>).
  useEffect(() => {
    const state = useSessionStore.getState();
    if (state.phase === "paired") {
      navigate("/session", { replace: true });
      return;
    }
    if (state.phase === "waiting" || state.phase === "pending") {
      const currentSelf = selfPeerFrom(state);
      if (currentSelf?.isHost) {
        const intent = state.session?.intent === "receive" ? "receive" : "send";
        navigate(`/pair?intent=${intent}`, { replace: true });
      }
      return;
    }
    if (state.phase === "connecting") return;
    if (!token) return;
    if (attemptedTokenRef.current === token) return;
    attemptedTokenRef.current = token;
    void submitCredential({ kind: "token", value: token });
  }, [token, navigate]);

  // A paired state always moves to the session screen.
  useEffect(() => {
    if (phase === "paired") navigate("/session", { replace: true });
  }, [phase, navigate]);

  // Hosts who land here are redirected to their pairing screen.
  useEffect(() => {
    if ((phase === "waiting" || phase === "pending") && self?.isHost) {
      const intent = session?.intent === "receive" ? "receive" : "send";
      navigate(`/pair?intent=${intent}`, { replace: true });
    }
  }, [phase, self, session, navigate]);

  // Stop the camera as soon as we leave the entry screen.
  useEffect(() => {
    if (phase !== "idle") stopScanner();
  }, [phase, stopScanner]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setScanError(null);
    const normalized = normalizePairingCode(code);
    if (!isValidPairingCode(normalized)) {
      setFormError("Enter the 6-character pairing code shown on the other device. Codes never contain 0, 1, I, or O.");
      return;
    }
    setFormError(null);
    void submitCredential({ kind: "code", value: normalized });
  };

  const onCodeChange = (value: string) => {
    setCode(normalizePairingCode(value).slice(0, 6));
    setFormError(null);
    if (phase !== "ended") clearNotices();
  };

  const cancelRequest = async () => {
    setLeaving(true);
    try {
      stopScanner();
      await leaveSession();
      navigate("/");
    } finally {
      setLeaving(false);
    }
  };

  const startOver = async () => {
    stopScanner();
    attemptedTokenRef.current = null;
    setCode("");
    setFormError(null);
    setScanError(null);
    await leaveSession();
  };

  /* ───────────── Waiting for approval (joiner pending) ───────────── */
  if (phase === "pending" && session && !self?.isHost) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-12 sm:px-6 sm:pt-20">
        <Card className="card-sheen animate-fade-up w-full overflow-hidden p-7 text-center sm:p-10">
          <div
            className="pointer-events-none absolute -right-24 -top-28 h-60 w-60 rounded-full bg-violet/15 blur-3xl"
            aria-hidden="true"
          />
          <div className="relative">
            <span className="pulse-rings mx-auto flex h-16 w-16 items-center justify-center rounded-3xl border border-violet/30 bg-violet/10 text-2xl text-violet shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
              <IconDevices />
            </span>
            <p className="mt-5 text-[0.68rem] font-semibold uppercase tracking-[0.2em] text-faint">
              Connection request sent
            </p>
            <h1 className="mt-1.5 font-display text-2xl font-semibold tracking-tight text-fg sm:text-[1.7rem]">
              Waiting for {host?.displayName ?? "the other device"} to approve
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              The other device received your request and needs to approve it before the connection is
              opened. Keep this page open.
            </p>

            {host && (
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-xs text-muted">
                <span className="inline-flex items-center gap-2 rounded-full border border-line bg-surface-2/60 px-3 py-1.5">
                  <IconShield className="text-ok" />
                  {host.displayName}
                </span>
                <span className="rounded-full border border-line bg-surface-2/60 px-3 py-1.5">
                  {deviceSummary(host)}
                </span>
                <span className="rounded-full border border-line bg-surface-2/60 px-3 py-1.5">
                  {host.role === "sender" ? "Will send files" : "Will receive files"}
                </span>
              </div>
            )}

            {peerOffline && (
              <Notice tone="warn" icon={<IconAlert />} className="mt-5 text-left">
                The other device went offline. Your request stays open for a short while — it will
                continue automatically when they return.
              </Notice>
            )}
            {signaling === "reconnecting" && (
              <Notice tone="warn" icon={<IconAlert />} className="mt-5 text-left">
                Reconnecting to the signaling server. Your request will continue automatically.
              </Notice>
            )}

            <div className="mt-6 inline-flex items-center gap-2 rounded-full border border-line bg-surface-2/50 px-4 py-2 text-sm text-muted">
              <Spinner className="h-4 w-4 text-accent" />
              Waiting for approval…
            </div>

            <div className="mt-6">
              <Button variant="secondary" onClick={() => void cancelRequest()} loading={leaving}>
                Cancel request
              </Button>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  /* ───────────── Reconnecting / restoring an existing session ───────────── */
  if (phase === "connecting" || phase === "paired" || phase === "waiting") {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-16 sm:px-6 sm:pt-24">
        <Card className="card-sheen w-full p-8 text-center sm:p-10">
          <span className="pulse-rings mx-auto flex h-16 w-16 items-center justify-center rounded-3xl border border-accent/25 bg-accent-soft text-accent">
            <Spinner className="h-6 w-6" />
          </span>
          <h1 className="mt-5 font-display text-xl font-semibold tracking-tight text-fg">
            {phase === "connecting" ? "Restoring your session…" : "Opening your session…"}
          </h1>
          <p className="mt-2 text-sm text-muted">
            {signaling === "reconnecting"
              ? "Waiting for the signaling server. This usually takes just a moment."
              : "One moment."}
          </p>
        </Card>
      </div>
    );
  }

  /* ───────────── Ended session ───────────── */
  if (phase === "ended") {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-12 sm:px-6 sm:pt-20">
        <Card className="card-sheen animate-fade-up w-full p-7 text-center sm:p-10">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface-2 text-2xl text-muted">
            {tokenFlow ? <IconAlert /> : <IconShield />}
          </span>
          <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight text-fg">
            {tokenFlow ? "Could not join this session" : "Session ended"}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            {endReason ?? "This session has ended. Ask the other device to show a new code."}
          </p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
            <Button variant="primary" icon={<IconQr />} onClick={() => void startOver()}>
              Enter a new code
            </Button>
            <Link to="/">
              <Button variant="secondary" icon={<IconArrowLeft />}>
                Back home
              </Button>
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  /* ───────────── Entry: manual code + QR scanner ───────────── */
  const scanning = scannerStatus === "starting" || scannerStatus === "scanning";
  const displayError = formError ?? scanError ?? error;
  const working = busy || joining || (tokenFlow && phase === "idle" && !error);

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-10 sm:px-6 sm:pt-16">
      <Card className="card-sheen animate-fade-up w-full overflow-hidden">
        <div
          className="pointer-events-none absolute -right-24 -top-28 h-60 w-60 rounded-full bg-accent/10 blur-3xl"
          aria-hidden="true"
        />
        <div className="relative p-6 sm:p-9">
          <div className="flex items-start gap-4">
            <span className="flex h-13 w-13 shrink-0 items-center justify-center rounded-2xl border border-accent/30 bg-[linear-gradient(160deg,var(--c-accent-soft),transparent)] text-2xl text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
              <IconQr />
            </span>
            <div>
              <p className="text-[0.68rem] font-semibold uppercase tracking-[0.2em] text-faint">
                Pairing
              </p>
              <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-fg sm:text-3xl">
                Join a session
              </h1>
              <p className="mt-1.5 text-sm leading-relaxed text-muted">
                Enter the 6-character code shown on the other device, or scan its QR code. Only join
                devices you trust.
              </p>
            </div>
          </div>

          {displayError && (
            <Notice tone="danger" icon={<IconAlert />} className="mt-5">
              {displayError}
            </Notice>
          )}

          <form onSubmit={onSubmit} className="mt-6" noValidate>
            <label
              htmlFor="pairing-code-input"
              className="text-[0.68rem] font-semibold uppercase tracking-[0.2em] text-faint"
            >
              Pairing code
            </label>
            <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
              <input
                id="pairing-code-input"
                name="code"
                type="text"
                inputMode="text"
                autoCapitalize="characters"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                maxLength={6}
                placeholder="ABC-DEF"
                value={code}
                disabled={working}
                onChange={(event) => onCodeChange(event.target.value)}
                aria-invalid={formError ? true : undefined}
                className="h-16 w-full rounded-2xl border border-line-strong bg-surface-2/70 px-4 text-center font-mono text-[1.7rem] font-semibold uppercase tracking-[0.32em] text-fg shadow-[inset_0_1px_2px_rgba(0,0,0,0.18)] transition-all placeholder:text-faint/80 focus:border-accent/70 focus:outline-none focus:ring-4 focus:ring-accent/15 sm:flex-1 sm:text-left"
                data-testid="join-code-input"
              />
              <Button
                type="submit"
                variant="primary"
                size="lg"
                className="h-16 sm:w-auto sm:rounded-2xl"
                loading={working}
                disabled={working}
                icon={<IconArrowRight />}
              >
                Connect
              </Button>
            </div>
            <p className="mt-2.5 text-xs text-faint">
              Codes use letters and numbers only (no 0, 1, I, or O) and expire quickly.
            </p>
          </form>

          <div className="my-7 flex items-center gap-3 text-[0.65rem] font-semibold uppercase tracking-[0.2em] text-faint">
            <span className="h-px flex-1 bg-line" aria-hidden="true" />
            or scan a QR code
            <span className="h-px flex-1 bg-line" aria-hidden="true" />
          </div>

          <div className="flex flex-col items-center gap-3.5">
            <div
              className={
                scanning
                  ? "relative w-full max-w-sm overflow-hidden rounded-3xl border border-line-strong bg-black shadow-[0_24px_60px_-28px_rgba(0,0,0,0.8)]"
                  : "hidden"
              }
            >
              <video
                ref={videoRef}
                className="aspect-square w-full object-cover"
                muted
                playsInline
                aria-label="Camera preview for QR scanning"
              />
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="relative h-3/5 w-3/5 rounded-2xl border-2 border-accent/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.4)]">
                  <span className="absolute inset-x-0 top-0 h-0.5 animate-scan-line bg-accent shadow-[0_0_12px_var(--c-accent)]" />
                  <span className="absolute -left-px -top-px h-5 w-5 rounded-tl-2xl border-l-[3px] border-t-[3px] border-accent" />
                  <span className="absolute -right-px -top-px h-5 w-5 rounded-tr-2xl border-r-[3px] border-t-[3px] border-accent" />
                  <span className="absolute -bottom-px -left-px h-5 w-5 rounded-bl-2xl border-b-[3px] border-l-[3px] border-accent" />
                  <span className="absolute -bottom-px -right-px h-5 w-5 rounded-br-2xl border-b-[3px] border-r-[3px] border-accent" />
                </div>
              </div>
              <p className="absolute inset-x-0 bottom-0 bg-black/60 px-3 py-2 text-center text-xs text-white backdrop-blur-sm">
                {scannerStatus === "starting"
                  ? "Starting camera…"
                  : "Point the camera at the pairing QR code"}
              </p>
            </div>

            {scannerError && (
              <Notice tone="warn" icon={<IconAlert />} className="w-full text-left">
                {scannerError}
              </Notice>
            )}

            {scanning ? (
              <Button variant="secondary" icon={<IconX />} onClick={stopScanner}>
                Stop camera
              </Button>
            ) : (
              <Button
                variant="secondary"
                icon={<IconCamera />}
                onClick={() => {
                  setScanError(null);
                  void startScanner();
                }}
                disabled={working}
              >
                Scan QR code with camera
              </Button>
            )}
            <p className="flex items-center gap-1.5 text-center text-xs text-faint">
              <IconCheckCircle className="text-sm text-ok" />
              Camera frames are processed on this device and never uploaded.
            </p>
          </div>

          <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5 text-sm">
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-full text-muted underline-offset-4 transition-colors hover:text-fg hover:underline"
            >
              <IconArrowLeft />
              Back home
            </Link>
            <Link
              to="/pair?intent=send"
              className="rounded-full text-muted underline-offset-4 transition-colors hover:text-fg hover:underline"
            >
              Start a new session instead
            </Link>
          </div>
        </div>
      </Card>
    </div>
  );
}
