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

const STEPS = [
  {
    title: "Open Handoff on both devices",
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

const TRUST_POINTS = [
  { value: "0", label: "bytes stored on our servers" },
  { value: "SHA-256", label: "integrity check on every file" },
  { value: "DTLS-SRTP", label: "encrypted peer-to-peer channel" },
  { value: "Apache-2.0", label: "open source, auditable code" },
];

export function HomePage() {
  useDocumentTitle("Handoff — Move files. No limits.");
  const phase = useSessionStore((state) => state.phase);
  const session = useSessionStore((state) => state.session);
  const selfPeerId = useSessionStore((state) => state.selfPeerId);
  const self = session && selfPeerId ? session.peers.find((peer) => peer.id === selfPeerId) ?? null : null;
  const activeSession = (phase === "waiting" || phase === "pending") && session;
  const resumeTarget = self?.isHost
    ? session?.intent === "receive"
      ? "/pair?intent=receive"
      : "/pair?intent=send"
    : "/join";

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pt-10 sm:px-6 sm:pt-16">
      {activeSession && (
        <Link
          to={resumeTarget}
          className="glass-bar mb-8 flex items-center justify-between gap-3 rounded-2xl border-accent/25 px-4 py-3 text-sm text-fg transition-all hover:-translate-y-px hover:border-accent/45"
        >
          <span className="flex items-center gap-2.5">
            <span className="h-2 w-2 animate-soft-pulse rounded-full bg-accent shadow-[0_0_10px_var(--c-accent)]" aria-hidden="true" />
            <span>
              You have an active pairing session.{" "}
              <span className="text-muted">
                {self?.isHost
                  ? "Return to the pairing screen to share your code."
                  : "Return to the waiting screen."}
              </span>
            </span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-accent">
            Resume <IconArrowRight />
          </span>
        </Link>
      )}

      {/* ───────────── Hero ───────────── */}
      <section className="relative">
        <div
          className="pointer-events-none absolute inset-x-0 -top-28 -z-10 mx-auto h-80 max-w-3xl rounded-full bg-accent/10 blur-[110px]"
          aria-hidden="true"
        />
        <div className="mx-auto max-w-3xl text-center">
          <Badge
            tone="accent"
            dot
            className="max-w-full px-3 py-1.5 text-[0.62rem] font-semibold uppercase tracking-[0.12em] sm:px-3.5 sm:text-[0.7rem] sm:tracking-[0.16em]"
          >
            An open source project by FOSI
          </Badge>
          <h1 className="mt-6 font-display text-[2.6rem] font-semibold leading-[0.98] tracking-[-0.04em] text-fg sm:text-[4.3rem]">
            Move files.
            <br />
            <span className="text-gradient-hero">No limits.</span>
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-muted sm:text-lg">
            Handoff moves files straight between your phone, tablet, and computer over an encrypted
            peer-to-peer connection. Pair with a QR code, approve the device, and send — no accounts,
            no cloud uploads, no artificial limits.
          </p>
        </div>

        {/* ───────────── Primary actions ───────────── */}
        <div className="mx-auto mt-12 grid max-w-4xl gap-4 sm:mt-14 sm:grid-cols-2 sm:gap-5">
          <Link
            to="/pair?intent=send"
            className="group card card-sheen relative overflow-hidden p-6 text-left transition-all duration-300 hover:-translate-y-1 hover:border-accent/35 sm:p-8"
          >
            <div
              className="pointer-events-none absolute -right-20 -top-24 h-64 w-64 rounded-full bg-accent/15 opacity-60 blur-3xl transition-opacity duration-500 group-hover:opacity-100"
              aria-hidden="true"
            />
            <div className="relative flex items-start justify-between gap-4">
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/40 bg-[linear-gradient(160deg,var(--c-accent),color-mix(in_srgb,var(--c-accent)_68%,var(--c-violet)))] text-2xl text-accent-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_16px_36px_-16px_var(--c-accent)]">
                <IconUpload />
              </span>
              <span className="flex h-10 w-10 items-center justify-center rounded-full border border-line bg-surface/60 text-muted transition-all duration-300 group-hover:border-accent/40 group-hover:bg-accent group-hover:text-accent-ink">
                <IconArrowRight />
              </span>
            </div>
            <h2 className="relative mt-6 font-display text-2xl font-semibold tracking-tight text-fg">
              Send files
            </h2>
            <p className="relative mt-2 max-w-md text-sm leading-relaxed text-muted">
              Show a QR code and a 6-character code. The receiving device scans or types it, then you
              approve the connection and pick what to send.
            </p>
            <div className="relative mt-6 flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-2 text-[0.82rem] font-semibold text-accent">
                Start sending
                <IconArrowRight className="transition-transform duration-300 group-hover:translate-x-1" />
              </span>
              <span className="hidden text-[0.65rem] font-semibold uppercase tracking-[0.16em] text-faint lg:inline">
                QR · Code · Link
              </span>
            </div>
          </Link>

          <Link
            to="/pair?intent=receive"
            className="group card card-sheen relative overflow-hidden p-6 text-left transition-all duration-300 hover:-translate-y-1 hover:border-violet/35 sm:p-8"
          >
            <div
              className="pointer-events-none absolute -right-20 -top-24 h-64 w-64 rounded-full bg-violet/15 opacity-60 blur-3xl transition-opacity duration-500 group-hover:opacity-100"
              aria-hidden="true"
            />
            <div className="relative flex items-start justify-between gap-4">
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-violet/35 bg-violet/12 text-2xl text-violet shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_16px_36px_-18px_var(--c-violet)]">
                <IconDownload />
              </span>
              <span className="flex h-10 w-10 items-center justify-center rounded-full border border-line bg-surface/60 text-muted transition-all duration-300 group-hover:border-violet/40 group-hover:bg-violet group-hover:text-accent-ink">
                <IconArrowRight />
              </span>
            </div>
            <h2 className="relative mt-6 font-display text-2xl font-semibold tracking-tight text-fg">
              Receive files
            </h2>
            <p className="relative mt-2 max-w-md text-sm leading-relaxed text-muted">
              Let the sending device scan your code, then review the file list and accept. Every file
              is verified before you choose where to save it.
            </p>
            <div className="relative mt-6 flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-2 text-[0.82rem] font-semibold text-violet">
                Start receiving
                <IconArrowRight className="transition-transform duration-300 group-hover:translate-x-1" />
              </span>
              <span className="hidden text-[0.65rem] font-semibold uppercase tracking-[0.16em] text-faint lg:inline">
                Review · Accept · Save
              </span>
            </div>
          </Link>
        </div>

        <div className="mx-auto mt-7 flex max-w-3xl flex-col items-center justify-center gap-3 sm:flex-row sm:gap-5">
          <Link
            to="/join"
            className="glass-bar group inline-flex max-w-full flex-wrap items-center justify-center gap-x-2.5 gap-y-1.5 rounded-2xl px-4 py-2.5 text-center text-sm font-medium text-fg transition-all hover:-translate-y-px hover:border-accent/35 sm:rounded-full sm:py-1.5 sm:pl-1.5 sm:pr-4"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconQr />
            </span>
            <span className="whitespace-nowrap">Have a pairing code?</span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap text-accent">
              Join a session
              <IconArrowRight className="transition-transform group-hover:translate-x-0.5" />
            </span>
          </Link>
          <span className="inline-flex items-center gap-2 text-xs text-faint">
            <IconDevices className="text-base" />
            Works between phones, tablets, and computers
          </span>
        </div>

        {/* ───────────── Trust strip ───────────── */}
        <div className="mx-auto mt-12 grid max-w-4xl grid-cols-2 gap-px overflow-hidden rounded-2xl border border-line bg-line md:grid-cols-4">
          {TRUST_POINTS.map((point) => (
            <div key={point.value} className="bg-surface/70 px-4 py-4 text-center backdrop-blur-xl">
              <p className="font-display text-base font-semibold tracking-tight text-fg sm:text-lg">
                {point.value}
              </p>
              <p className="mt-1 text-[0.7rem] leading-snug text-faint">{point.label}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ───────────── Features (bento) ───────────── */}
      <section className="mt-24 sm:mt-32" aria-labelledby="features-heading">
        <div className="mx-auto max-w-2xl text-center">
          <Eyebrow>Why Handoff</Eyebrow>
          <h2
            id="features-heading"
            className="mt-3 font-display text-3xl font-semibold tracking-tight text-fg sm:text-4xl"
          >
            Built for files that should stay yours
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-muted sm:text-base">
            Everything is designed around one idea: your data moves between your devices and nowhere
            else.
          </p>
        </div>

        <div className="mt-10 grid gap-4 md:grid-cols-3">
          {/* Large feature: Direct by default */}
          <Card className="group relative flex flex-col overflow-hidden p-6 sm:p-8 md:col-span-2 md:row-span-2">
            <div
              className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-accent/10 blur-3xl transition-opacity duration-500 group-hover:opacity-100"
              aria-hidden="true"
            />
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-accent/25 bg-accent-soft text-2xl text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
              <IconZap />
            </span>
            <h3 className="mt-5 font-display text-xl font-semibold tracking-tight text-fg">
              Direct by default
            </h3>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
              Files travel over an encrypted WebRTC data channel between your devices. When your
              network blocks a direct path, an optional TURN relay takes over — and the app tells you
              which path is in use.
            </p>

            <div className="dot-grid relative mt-auto overflow-hidden rounded-2xl border border-line bg-surface-2/40 px-4 py-7 sm:px-8">
              <div className="relative flex items-center gap-3 sm:gap-6">
                <div className="flex shrink-0 flex-col items-center gap-2">
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-accent/30 bg-accent-soft text-xl text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
                    <IconUpload />
                  </span>
                  <span className="whitespace-nowrap text-[0.6rem] font-semibold uppercase tracking-[0.1em] text-faint sm:text-[0.65rem] sm:tracking-[0.14em]">
                    This device
                  </span>
                </div>

                <div className="flex min-w-0 flex-1 flex-col items-center gap-3">
                  <span className="hidden items-center gap-1.5 rounded-full border border-line bg-surface/80 px-2.5 py-1 text-[0.65rem] font-medium text-muted backdrop-blur sm:inline-flex">
                    <IconLock className="text-accent" />
                    DTLS-SRTP encrypted
                  </span>
                  <div className="beam-track w-full" aria-hidden="true">
                    <span className="beam-dot" />
                    <span className="beam-dot" />
                    <span className="beam-dot" />
                  </div>
                  <span className="text-[0.65rem] font-medium text-faint">peer-to-peer · no server hop</span>
                </div>

                <div className="flex shrink-0 flex-col items-center gap-2">
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-violet/30 bg-violet/10 text-xl text-violet shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
                    <IconDownload />
                  </span>
                  <span className="whitespace-nowrap text-[0.6rem] font-semibold uppercase tracking-[0.1em] text-faint sm:text-[0.65rem] sm:tracking-[0.14em]">
                    Their device
                  </span>
                </div>
              </div>
            </div>
          </Card>

          {/* Verified */}
          <Card className="group relative overflow-hidden p-6 sm:p-7">
            <div
              className="pointer-events-none absolute -right-16 -top-16 h-40 w-40 rounded-full bg-violet/10 blur-3xl"
              aria-hidden="true"
            />
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-violet/25 bg-violet/10 text-xl text-violet shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
              <IconShield />
            </span>
            <h3 className="mt-4 font-display text-lg font-semibold tracking-tight text-fg">
              Every byte verified
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              Each file carries a SHA-256 checksum. The receiver checks every byte before a file is
              marked ready, and interrupted transfers pick up where they left off.
            </p>
            <div className="mt-5 rounded-2xl border border-line bg-surface-2/50 p-3.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[0.68rem] uppercase tracking-[0.12em] text-faint">
                <span>SHA-256</span>
                <span className="inline-flex items-center gap-1 normal-case tracking-normal text-ok">
                  <IconCheckCircle className="text-sm" /> verified
                </span>
              </div>
              <p className="mt-2 truncate font-mono text-[0.72rem] tracking-tight text-muted">
                9f2c·a71e·4bd0·e6f3·1c88·d05a
              </p>
            </div>
          </Card>

          {/* No accounts */}
          <Card className="group relative overflow-hidden p-6 sm:p-7">
            <div
              className="pointer-events-none absolute -right-16 -top-16 h-40 w-40 rounded-full bg-accent/10 blur-3xl"
              aria-hidden="true"
            />
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-accent/25 bg-accent-soft text-xl text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
              <IconLock />
            </span>
            <h3 className="mt-4 font-display text-lg font-semibold tracking-tight text-fg">
              No accounts. No cloud.
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              The signaling server only introduces the two devices. File names and contents never pass
              through it — there is nothing to store, scan, or subscribe to.
            </p>
            <div className="mt-5 grid grid-cols-3 gap-2">
              {[
                ["0", "accounts"],
                ["0", "uploads"],
                ["1:1", "sessions"],
              ].map(([value, label]) => (
                <div
                  key={label}
                  className="rounded-xl border border-line bg-surface-2/50 px-2 py-2.5 text-center"
                >
                  <p className="font-display text-lg font-semibold text-fg">{value}</p>
                  <p className="text-[0.6rem] font-semibold uppercase tracking-[0.14em] text-faint">
                    {label}
                  </p>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </section>

      {/* ───────────── How it works ───────────── */}
      <section className="mt-24 sm:mt-32" aria-labelledby="how-heading">
        <div className="mx-auto max-w-2xl text-center">
          <Eyebrow>How it works</Eyebrow>
          <h2
            id="how-heading"
            className="mt-3 font-display text-3xl font-semibold tracking-tight text-fg sm:text-4xl"
          >
            Three steps, no setup
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-muted sm:text-base">
            From opening the page to a verified file on disk in under a minute.
          </p>
        </div>
        <div className="relative mt-10 grid gap-4 md:grid-cols-3">
          <div
            className="pointer-events-none absolute left-[16%] right-[16%] top-[52px] hidden h-px bg-gradient-to-r from-transparent via-line-strong to-transparent md:block"
            aria-hidden="true"
          />
          {STEPS.map((step, index) => (
            <Card key={step.title} className="relative p-6 sm:p-7">
              <div className="flex items-center gap-3">
                <span className="relative z-10 flex h-11 w-11 items-center justify-center rounded-2xl border border-accent/30 bg-surface font-display text-sm font-semibold text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span className="h-px flex-1 bg-line" aria-hidden="true" />
                <span className="text-[0.65rem] font-semibold uppercase tracking-[0.18em] text-faint">
                  Step {index + 1}
                </span>
              </div>
              <h3 className="mt-5 font-display text-lg font-semibold tracking-tight text-fg">
                {step.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">{step.text}</p>
            </Card>
          ))}
        </div>
      </section>

      {/* ───────────── Honest notes ───────────── */}
      <section className="mt-20 sm:mt-24">
        <div className="card relative overflow-hidden p-6 sm:p-8">
          <div
            className="pointer-events-none absolute -left-24 -top-24 h-64 w-64 rounded-full bg-accent/10 blur-3xl"
            aria-hidden="true"
          />
          <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-4">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-ok/25 bg-accent-soft text-xl text-ok">
                <IconCheckCircle />
              </span>
              <div>
                <p className="font-display text-lg font-semibold tracking-tight text-fg">
                  What Handoff will never do
                </p>
                <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted">
                  It will not ask you to create an account, will not upload your files to a server, and
                  will not show a progress bar or speed that is not measured from real transfer data.
                  Both devices must stay on the page while a transfer is running.
                </p>
              </div>
            </div>
            <Link
              to="/settings"
              className="btn-secondary inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-2xl px-5 text-sm font-medium transition-all"
            >
              Settings
              <IconArrowRight />
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
