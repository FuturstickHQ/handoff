import { Link } from "react-router-dom";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { useSessionStore } from "../stores/sessionStore";
import {
  IconArrowRight,
  IconCheckCircle,
  IconDevices,
  IconDownload,
  IconLock,
  IconQr,
  IconShield,
  IconUpload,
  IconZap,
} from "../components/icons";
import { Badge, Card, Eyebrow } from "../components/ui";

const FEATURES = [
  {
    icon: <IconZap />,
    title: "Direct by default",
    text: "Files travel over an encrypted WebRTC data channel between your devices. When your network blocks a direct path, an optional TURN relay takes over — and the app tells you which path is in use.",
  },
  {
    icon: <IconShield />,
    title: "Every byte verified",
    text: "Each file carries a SHA-256 checksum. The receiver checks every byte before a file is marked ready, and interrupted transfers pick up where they left off.",
  },
  {
    icon: <IconLock />,
    title: "No accounts. No cloud.",
    text: "The signaling server only introduces the two devices. File names and contents never pass through it — there is nothing to store, scan, or subscribe to.",
  },
];

const STEPS = [
  {
    title: "Open FOSI Drop on both devices",
    text: "One device chooses Send files and shows a QR code and a short pairing code. No sign-up, no app install.",
  },
  {
    title: "Pair and approve",
    text: "The other device scans the QR or enters the code. The host reviews who is asking and explicitly approves the connection.",
  },
  {
    title: "Send and save",
    text: "Pick files or whole folders. The receiver sees the list, accepts, and chooses where to save each verified file.",
  },
];

export function HomePage() {
  useDocumentTitle("FOSI Drop — Your files. Your devices. Directly.");
  const phase = useSessionStore((state) => state.phase);
  const session = useSessionStore((state) => state.session);
  const selfPeerId = useSessionStore((state) => state.selfPeerId);
  const self = session && selfPeerId ? session.peers.find((peer) => peer.id === selfPeerId) ?? null : null;
  const activeSession = (phase === "waiting" || phase === "pending") && session;
  const resumeTarget = self?.isHost ? "/pair" : "/join";

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pt-10 sm:px-6 sm:pt-16">
      {activeSession && (
        <Link
          to={resumeTarget}
          className="mb-6 flex items-center justify-between gap-3 rounded-2xl border border-accent/25 bg-accent-soft px-4 py-3 text-sm text-fg transition-colors hover:border-accent/40"
        >
          <span>
            You have an active pairing session.{" "}
            <span className="text-muted">
              {self?.isHost ? "Return to the pairing screen to share your code." : "Return to the waiting screen."}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 font-medium text-accent">
            Resume <IconArrowRight />
          </span>
        </Link>
      )}

      {/* ───────────── Hero ───────────── */}
      <section className="relative">
        <div className="mx-auto max-w-3xl text-center">
          <Badge tone="accent" dot>
            Open source · Peer-to-peer file transfer
          </Badge>
          <h1 className="mt-5 font-display text-[2.4rem] font-semibold leading-[1.05] tracking-[-0.03em] text-fg sm:text-6xl">
            Your files. Your devices.
            <br />
            <span className="bg-gradient-to-r from-accent via-accent to-violet bg-clip-text text-transparent">
              Directly.
            </span>
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-muted sm:text-lg">
            FOSI Drop moves files straight between your phone, tablet, and computer over an encrypted
            peer-to-peer connection. Pair with a QR code, approve the device, and send — no accounts,
            no cloud uploads, no artificial limits.
          </p>
        </div>

        {/* ───────────── Primary actions ───────────── */}
        <div className="mx-auto mt-10 grid max-w-4xl gap-4 sm:grid-cols-2">
          <Link
            to="/pair?intent=send"
            className="group card relative overflow-hidden p-6 text-left transition-all duration-200 hover:-translate-y-0.5 hover:border-accent/35 sm:p-7"
          >
            <div className="flex items-start justify-between gap-4">
              <span className="flex h-13 w-13 items-center justify-center rounded-2xl bg-accent text-2xl text-accent-ink shadow-[0_12px_30px_-12px_var(--c-accent)]">
                <IconUpload />
              </span>
              <span className="flex h-9 w-9 items-center justify-center rounded-full border border-line text-muted transition-all group-hover:border-accent/40 group-hover:text-accent">
                <IconArrowRight />
              </span>
            </div>
            <h2 className="mt-5 font-display text-xl font-semibold tracking-tight text-fg">
              Send files
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">
              Show a QR code and a 6-character code. The receiving device scans or types it, then you
              approve the connection and pick what to send.
            </p>
            <p className="mt-4 text-xs font-medium text-accent">Start sending →</p>
          </Link>

          <Link
            to="/pair?intent=receive"
            className="group card relative overflow-hidden p-6 text-left transition-all duration-200 hover:-translate-y-0.5 hover:border-violet/35 sm:p-7"
          >
            <div className="flex items-start justify-between gap-4">
              <span className="flex h-13 w-13 items-center justify-center rounded-2xl border border-violet/25 bg-violet/10 text-2xl text-violet">
                <IconDownload />
              </span>
              <span className="flex h-9 w-9 items-center justify-center rounded-full border border-line text-muted transition-all group-hover:border-violet/40 group-hover:text-violet">
                <IconArrowRight />
              </span>
            </div>
            <h2 className="mt-5 font-display text-xl font-semibold tracking-tight text-fg">
              Receive files
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">
              Let the sending device scan your code, then review the file list and accept. Every file
              is verified before you choose where to save it.
            </p>
            <p className="mt-4 text-xs font-medium text-violet">Start receiving →</p>
          </Link>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm text-muted">
          <Link
            to="/join"
            className="inline-flex items-center gap-2 rounded-xl px-2 py-1 font-medium text-fg underline-offset-4 hover:underline"
          >
            <IconQr className="text-base text-accent" />
            Have a pairing code? Join a session
          </Link>
          <span className="hidden h-4 w-px bg-line sm:block" aria-hidden="true" />
          <span className="inline-flex items-center gap-2 text-xs text-faint">
            <IconDevices className="text-base" />
            Works between phones, tablets, and computers
          </span>
        </div>
      </section>

      {/* ───────────── Features ───────────── */}
      <section className="mt-20 sm:mt-24" aria-labelledby="features-heading">
        <div className="mx-auto max-w-2xl text-center">
          <Eyebrow>Why FOSI Drop</Eyebrow>
          <h2 id="features-heading" className="mt-2 font-display text-2xl font-semibold tracking-tight text-fg sm:text-3xl">
            Built for files that should stay yours
          </h2>
        </div>
        <div className="mt-8 grid gap-4 md:grid-cols-3">
          {FEATURES.map((feature) => (
            <Card key={feature.title} className="p-6">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-line bg-surface-2 text-xl text-accent">
                {feature.icon}
              </span>
              <h3 className="mt-4 font-display text-lg font-semibold tracking-tight text-fg">
                {feature.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">{feature.text}</p>
            </Card>
          ))}
        </div>
      </section>

      {/* ───────────── How it works ───────────── */}
      <section className="mt-20 sm:mt-24" aria-labelledby="how-heading">
        <div className="mx-auto max-w-2xl text-center">
          <Eyebrow>How it works</Eyebrow>
          <h2 id="how-heading" className="mt-2 font-display text-2xl font-semibold tracking-tight text-fg sm:text-3xl">
            Three steps, no setup
          </h2>
        </div>
        <div className="mt-8 grid gap-4 md:grid-cols-3">
          {STEPS.map((step, index) => (
            <Card key={step.title} className="p-6">
              <div className="flex items-center gap-3">
                <span className="flex h-8 w-8 items-center justify-center rounded-full border border-accent/25 bg-accent-soft font-mono text-sm font-semibold text-accent">
                  {index + 1}
                </span>
                <span className="h-px flex-1 bg-line" aria-hidden="true" />
              </div>
              <h3 className="mt-4 font-display text-base font-semibold tracking-tight text-fg">
                {step.title}
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted">{step.text}</p>
            </Card>
          ))}
        </div>
      </section>

      {/* ───────────── Honest notes ───────────── */}
      <section className="mt-16 sm:mt-20">
        <Card className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between sm:p-7">
          <div className="flex items-start gap-3">
            <IconCheckCircle className="mt-0.5 shrink-0 text-xl text-ok" />
            <div>
              <p className="font-medium text-fg">What FOSI Drop will never do</p>
              <p className="mt-1 text-sm leading-relaxed text-muted">
                It will not ask you to create an account, will not upload your files to a server, and
                will not show a progress bar or speed that is not measured from real transfer data.
                Both devices must stay on the page while a transfer is running.
              </p>
            </div>
          </div>
          <Link
            to="/settings"
            className="shrink-0 text-sm font-medium text-accent underline-offset-4 hover:underline"
          >
            Settings →
          </Link>
        </Card>
      </section>
    </div>
  );
}
