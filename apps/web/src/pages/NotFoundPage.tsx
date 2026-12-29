import { Link } from "react-router-dom";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { IconArrowLeft } from "../components/icons";
import { Button } from "../components/ui";

export function NotFoundPage() {
  useDocumentTitle("Page not found · Handoff");
  return (
    <div className="relative mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-20 text-center sm:px-6 sm:pt-32">
      <div
        className="pointer-events-none absolute left-1/2 top-8 -z-10 h-64 w-64 -translate-x-1/2 rounded-full bg-accent/10 blur-3xl"
        aria-hidden="true"
      />
      <p className="text-gradient-hero font-display text-7xl font-semibold tracking-[-0.05em] sm:text-8xl">
        404
      </p>
      <h1 className="mt-4 font-display text-2xl font-semibold tracking-tight text-fg sm:text-3xl">
        This page doesn&apos;t exist
      </h1>
      <p className="mt-2.5 max-w-md text-sm leading-relaxed text-muted">
        The link may be broken or the page may have moved. Pairing links look like{" "}
        <span className="rounded-md border border-line bg-surface-2/70 px-1.5 py-0.5 font-mono text-xs text-fg">
          /#/join?t=…
        </span>
        .
      </p>
      <div className="mt-7">
        <Link to="/">
          <Button variant="primary" icon={<IconArrowLeft />}>
            Back home
          </Button>
        </Link>
      </div>
    </div>
  );
}
