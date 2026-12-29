import { Link, useNavigate } from "react-router-dom";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { useWakeLock } from "../hooks/useWakeLock";
import { TransferPanel } from "../components/TransferPanel";
import { IconAlert, IconArrowLeft, IconDownload, IconShield, IconUpload } from "../components/icons";
import { Button, Card, Spinner } from "../components/ui";
import { useSessionStore } from "../stores/sessionStore";
import { useSettingsStore } from "../stores/settingsStore";

export function SessionPage() {
  useDocumentTitle("Session · Handoff");
  const navigate = useNavigate();
  const phase = useSessionStore((state) => state.phase);
  const endReason = useSessionStore((state) => state.endReason);
  const signaling = useSessionStore((state) => state.signaling);
  const keepScreenAwake = useSettingsStore((state) => state.keepScreenAwake);

  useWakeLock(phase === "paired" && keepScreenAwake);

  if (phase === "paired") {
    return (
      <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 sm:py-10">
        <TransferPanel />
      </div>
    );
  }

  if (phase === "connecting" || phase === "pending" || phase === "waiting") {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-16 sm:px-6 sm:pt-24">
        <Card className="card-sheen w-full p-8 text-center sm:p-10">
          <span className="pulse-rings mx-auto flex h-16 w-16 items-center justify-center rounded-3xl border border-accent/25 bg-accent-soft text-accent">
            <Spinner className="h-6 w-6" />
          </span>
          <h1 className="mt-5 font-display text-xl font-semibold tracking-tight text-fg">
            Restoring your session…
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            {signaling === "reconnecting"
              ? "Reconnecting to the signaling server. Your session will continue automatically."
              : "Reconnecting to the other device. This usually takes just a moment."}
          </p>
        </Card>
      </div>
    );
  }

  if (phase === "ended") {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-12 sm:px-6 sm:pt-20">
        <Card className="card-sheen animate-fade-up w-full p-8 text-center sm:p-10">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-warn/25 bg-warn/10 text-2xl text-warn">
            <IconAlert />
          </span>
          <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight text-fg">
            This session has ended
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            {endReason ?? "The connection to the other device was closed."}
          </p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
            <Button variant="primary" onClick={() => navigate("/pair?intent=send")}>
              Start a new session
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
    <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-12 sm:px-6 sm:pt-20">
      <Card className="card-sheen w-full p-8 text-center sm:p-10">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface-2 text-2xl text-muted">
          <IconShield />
        </span>
        <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight text-fg">
          No active session
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Pair two devices first. One device shows a code, the other joins, and both approve the
          connection before any files move.
        </p>
        <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
          <Link to="/pair?intent=send">
            <Button variant="primary" icon={<IconUpload />}>
              Send files
            </Button>
          </Link>
          <Link to="/pair?intent=receive">
            <Button variant="secondary" icon={<IconDownload />}>
              Receive files
            </Button>
          </Link>
        </div>
      </Card>
    </div>
  );
}
