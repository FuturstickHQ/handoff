import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { SessionIntent } from "@fosi-drop/protocol";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { PairingPanel } from "../components/PairingPanel";
import {
  IconAlert,
  IconArrowLeft,
  IconQr,
  IconRetry,
  IconShield,
  IconX,
} from "../components/icons";
import { Button, Card, Notice, Spinner } from "../components/ui";
import { createSession, leaveSession, useSessionStore } from "../stores/sessionStore";

function parseIntent(value: string | null): SessionIntent {
  return value === "receive" ? "receive" : "send";
}

export function PairPage() {
  const [searchParams] = useSearchParams();
  const intent = parseIntent(searchParams.get("intent"));
  const navigate = useNavigate();
  useDocumentTitle(intent === "send" ? "Send files · Handoff" : "Receive files · Handoff");

  const phase = useSessionStore((state) => state.phase);
  const session = useSessionStore((state) => state.session);
  const selfPeerId = useSessionStore((state) => state.selfPeerId);
  const busy = useSessionStore((state) => state.busy);
  const error = useSessionStore((state) => state.error);
  const endReason = useSessionStore((state) => state.endReason);
  const signaling = useSessionStore((state) => state.signaling);

  const self = session && selfPeerId ? session.peers.find((peer) => peer.id === selfPeerId) ?? null : null;
  const [leaving, setLeaving] = useState(false);

  // Keep the hosted session in sync with the intent in the URL. Arriving with
  // no session starts one; switching Send/Receive from the header while this
  // device is hosting replaces the waiting session so the URL, the active
  // header pill, and the pairing panel always agree.
  useEffect(() => {
    if (phase === "idle") {
      void createSession(intent);
      return;
    }
    if (phase !== "waiting" && phase !== "pending") return;
    if (!self?.isHost || !session) return;
    if (session.intent === intent) return;
    // leaveSession moves the store to "idle"; the idle branch above then
    // starts the replacement session with the latest intent.
    void leaveSession();
  }, [intent, phase, self, session]);

  // If a host session is resumed and turns out to be the joiner side, go to /join.
  useEffect(() => {
    if ((phase === "waiting" || phase === "pending") && self && !self.isHost) {
      navigate("/join", { replace: true });
    }
  }, [phase, self, navigate]);

  const retryCreate = () => {
    void createSession(intent);
  };

  const cancelSession = async () => {
    setLeaving(true);
    try {
      await leaveSession();
      navigate("/");
    } finally {
      setLeaving(false);
    }
  };

  /* ───────────── Existing host session: show pairing panel ───────────── */
  if ((phase === "waiting" || phase === "pending") && session && self?.isHost) {
    return (
      <div className="mx-auto w-full max-w-5xl px-4 pt-8 sm:px-6 sm:pt-12">
        <PairingPanel />
        <div className="mt-6 flex flex-wrap items-center justify-center gap-4 text-sm">
          <button
            type="button"
            onClick={() => void cancelSession()}
            disabled={leaving}
            className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-muted underline-offset-4 transition-colors hover:text-fg hover:underline disabled:opacity-50"
          >
            <IconX className="text-base" />
            Cancel this session
          </button>
          <span className="hidden h-4 w-px bg-line sm:block" aria-hidden="true" />
          <Link
            to="/join"
            className="rounded-full px-2 py-1 text-muted underline-offset-4 transition-colors hover:text-fg hover:underline"
          >
            Have a pairing code? Join instead
          </Link>
        </div>
      </div>
    );
  }

  /* ───────────── Creating / resuming ───────────── */
  if (phase === "idle" || phase === "connecting") {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-16 sm:px-6 sm:pt-24">
        <Card className="card-sheen w-full p-8 text-center sm:p-10">
          {error ? (
            <>
              <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-danger/25 bg-danger-soft text-2xl text-danger">
                <IconAlert />
              </span>
              <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight text-fg">
                Could not start a session
              </h1>
              <Notice tone="danger" className="mt-4 text-left">
                {error}
              </Notice>
              <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
                <Button variant="primary" icon={<IconRetry />} loading={busy} onClick={retryCreate}>
                  Try again
                </Button>
                <Link to="/">
                  <Button variant="secondary" icon={<IconArrowLeft />}>
                    Back home
                  </Button>
                </Link>
              </div>
            </>
          ) : (
            <>
              <span className="pulse-rings mx-auto flex h-16 w-16 items-center justify-center rounded-3xl border border-accent/25 bg-accent-soft text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
                <Spinner className="h-6 w-6" />
              </span>
              <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight text-fg">
                {phase === "connecting"
                  ? "Reconnecting to your session…"
                  : intent === "send"
                    ? "Creating a secure session…"
                    : "Preparing your receiving session…"}
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-muted">
                {signaling === "reconnecting"
                  ? "Waiting for the signaling server. This usually takes just a moment."
                  : "Requesting a one-time pairing code and QR code from the signaling server."}
              </p>
            </>
          )}
        </Card>
      </div>
    );
  }

  /* ───────────── Session ended ───────────── */
  if (phase === "ended") {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-16 sm:px-6 sm:pt-24">
        <Card className="card-sheen w-full p-8 text-center sm:p-10">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface-2 text-2xl text-muted">
            <IconShield />
          </span>
          <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight text-fg">
            This session has ended
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            {endReason ?? "The pairing session is no longer active."}
          </p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
            <Button variant="primary" icon={<IconQr />} onClick={retryCreate} loading={busy}>
              Create a new code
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

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-16 sm:px-6 sm:pt-24">
      <Card className="w-full p-8 text-center">
        <Spinner className="mx-auto h-6 w-6 text-accent" />
        <p className="mt-3 text-sm text-muted">Loading session…</p>
      </Card>
    </div>
  );
}
