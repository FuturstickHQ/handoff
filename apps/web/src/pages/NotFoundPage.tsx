import { Link } from "react-router-dom";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { IconArrowLeft } from "../components/icons";
import { Button, Card } from "../components/ui";

export function NotFoundPage() {
  useDocumentTitle("Page not found · FOSI Drop");
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 pt-16 sm:px-6 sm:pt-24">
      <Card className="w-full p-8 text-center">
        <p className="font-mono text-sm font-semibold tracking-[0.2em] text-accent">404</p>
        <h1 className="mt-2 font-display text-2xl font-semibold tracking-tight text-fg">
          This page doesn&apos;t exist
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          The link may be broken or the page may have moved. Pairing links look like{" "}
          <span className="font-mono text-xs text-fg">/#/join?t=…</span>.
        </p>
        <div className="mt-6">
          <Link to="/">
            <Button variant="primary" icon={<IconArrowLeft />}>
              Back home
            </Button>
          </Link>
        </div>
      </Card>
    </div>
  );
}
