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
  useDocumentTitle("Join a session · FOSI Drop");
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
        "That QR code isn't a FOSI Drop pairing code. Ask the other device to show its FOSI Drop QR code, or type the 6-character code.",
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
      if (currentSelf?.isHost) navigate("/pair", { replace: true });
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
      navigate("/pair", { replace: true });
    }
  }, [phase, self, navigate]);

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
        <Card className="animate-fade-up w-full p-7 text-center sm:p-9">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-violet/25 bg-violet/10 text-2xl text-violet">
            <IconDevices />
          </span>
          <p className="mt-5 text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-faint">
            Connection request sent
          </p>
          <h1 className="mt-1.5 font-display text-2xl font-semibold tracking-tight text-fg">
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

          <div className="mt-6 flex items-center justify-center gap-2 text-sm text-muted">
            <Spinner className="h-4 w-4 text-accent" />
            Waiting for approval…
          </div>

          <div className="mt-6">
            <Button variant="secondary" onClick={() => void cancelRequest()} loading={leaving}>
              Cancel request
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  /* ───────────── Reconnecting / restoring an existing session ───────────── */
  if (phase === "connecting" || phase === "paired" || phase === "waiting") {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-16 sm:px-6 sm:pt-24">
        <Card className="w-full p-8 text-center">
          <Spinner className="mx-auto h-6 w-6 text-accent" />
          <h1 className="mt-4 font-display text-xl font-semibold tracking-tight text-fg">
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
        <Card className="animate-fade-up w-full p-7 text-center sm:p-9">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface-2 text-2xl text-muted">
            {tokenFlow ? <IconAlert /> : <IconShield />}
          </span>
          <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight text-fg">
            {tokenFlow ? "Could not join this session" : "Session ended"}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            {endReason ?? "This session has ended. Ask the other device to show a new code."}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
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
      <Card className="animate-fade-up w-full p-6 sm:p-8">
        <div className="flex items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-accent/25 bg-accent-soft text-2xl text-accent">
            <IconQr />
          </span>
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-fg">
              Join a session
            </h1>
            <p className="mt-1 text-sm leading-relaxed text-muted">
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
            className="text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-faint"
          >
            Pairing code
          </label>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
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
              className="h-14 w-full flex-1 rounded-2xl border border-line-strong bg-surface-2 px-4 text-center font-mono text-2xl font-semibold uppercase tracking-[0.3em] text-fg placeholder:text-faint/60 focus:border-accent focus:outline-none sm:text-left"
              data-testid="join-code-input"
            />
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="sm:w-auto"
              loading={working}
              disabled={working}
              icon={<IconArrowRight />}
            >
              Connect
            </Button>
          </div>
          <p className="mt-2 text-xs text-faint">
            Codes use letters and numbers only (no 0, 1, I, or O) and expire quickly.
          </p>
        </form>

        <div className="my-6 flex items-center gap-3 text-xs text-faint">
          <span className="h-px flex-1 bg-line" aria-hidden="true" />
          or scan a QR code
          <span className="h-px flex-1 bg-line" aria-hidden="true" />
        </div>

        <div className="flex flex-col items-center gap-3">
          <div
            className={
              scanning
                ? "relative w-full max-w-sm overflow-hidden rounded-2xl border border-line-strong bg-black"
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
              <div className="relative h-3/5 w-3/5 rounded-2xl border-2 border-accent/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]">
                <span className="absolute inset-x-0 top-0 h-0.5 animate-scan-line bg-accent" />
              </div>
            </div>
            <p className="absolute inset-x-0 bottom-0 bg-black/55 px-3 py-2 text-center text-xs text-white">
              {scannerStatus === "starting" ? "Starting camera…" : "Point the camera at the pairing QR code"}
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

        <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5 text-sm">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-muted underline-offset-4 hover:text-fg hover:underline"
          >
            <IconArrowLeft />
            Back home
          </Link>
          <Link to="/pair?intent=send" className="text-muted underline-offset-4 hover:text-fg hover:underline">
            Start a new session instead
          </Link>
        </div>
      </Card>
    </div>
  );
}
