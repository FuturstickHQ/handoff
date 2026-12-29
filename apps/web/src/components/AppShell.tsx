import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { applyTheme, resolveTheme, useSettingsStore } from "../stores/settingsStore";
import { Logo, IconMoon, IconSettings, IconSun } from "./icons";
import { cx } from "./ui";

const NAV_LINKS = [
  { to: "/pair?intent=send", label: "Send", intent: "send" },
  { to: "/pair?intent=receive", label: "Receive", intent: "receive" },
] as const;

function navClass(isActive: boolean): string {
  return cx(
    "relative inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[0.8rem] font-medium transition-all duration-200 sm:gap-1.5 sm:px-4 sm:text-sm",
    isActive
      ? "bg-surface-2 text-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_6px_16px_-10px_rgba(0,0,0,0.6)]"
      : "text-muted hover:text-fg",
  );
}

const ICON_BUTTON =
  "inline-flex h-8 w-8 items-center justify-center rounded-full border border-line bg-surface/50 text-muted backdrop-blur-md transition-all duration-200 hover:-translate-y-px hover:border-line-strong hover:text-fg sm:h-9 sm:w-9";

export function AppShell({ children }: { children: ReactNode }) {
  const theme = useSettingsStore((state) => state.theme);
  const setTheme = useSettingsStore((state) => state.setTheme);
  const location = useLocation();
  const resolved = resolveTheme(theme);

  const toggleTheme = () => {
    const next = resolved === "dark" ? "light" : "dark";
    setTheme(next);
    applyTheme(next);
  };

  const isSessionRoute = location.pathname === "/session" || location.pathname === "/join";

  // Send and Receive share the /pair page and differ only by ?intent=, so the
  // active pill comes from the route + intent instead of pathname alone.
  const intentParam = new URLSearchParams(location.search).get("intent");
  const activeIntent =
    location.pathname === "/receive"
      ? "receive"
      : location.pathname === "/pair"
        ? intentParam === "receive"
          ? "receive"
          : "send"
        : null;

  return (
    <div className="relative flex min-h-dvh flex-col">
      <div className="app-backdrop" aria-hidden="true">
        <div className="app-backdrop-grid" />
        <div className="app-aurora app-aurora-a" />
        <div className="app-aurora app-aurora-b" />
        <div className="app-aurora app-aurora-c" />
        <div className="app-grain" />
        <div className="app-vignette" />
      </div>

      <header className="sticky top-0 z-30 border-b border-line bg-bg/55 backdrop-blur-2xl">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:h-[4.5rem] sm:px-6">
          <Link to="/" className="shrink-0 rounded-2xl" aria-label="Handoff home">
            <Logo />
          </Link>

          <nav className="flex items-center gap-1.5 sm:gap-2" aria-label="Main navigation">
            <div className="glass-bar flex items-center gap-0.5 rounded-full p-1">
              {NAV_LINKS.map((link) => {
                const isActive = activeIntent === link.intent;
                return (
                  <Link
                    key={link.intent}
                    to={link.to}
                    className={navClass(isActive)}
                    aria-current={isActive ? "page" : undefined}
                  >
                    {isActive && (
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-accent shadow-[0_0_8px_var(--c-accent)]"
                        aria-hidden="true"
                      />
                    )}
                    {link.label}
                  </Link>
                );
              })}
            </div>

            <span className="mx-0.5 hidden h-5 w-px bg-line sm:block" aria-hidden="true" />

            <Link
              to="/settings"
              className={cx(
                ICON_BUTTON,
                location.pathname === "/settings" && "border-accent/30 bg-accent-soft text-accent",
              )}
              aria-label="Settings"
              title="Settings"
            >
              <IconSettings className="text-[1.1rem]" />
            </Link>
            <button
              type="button"
              onClick={toggleTheme}
              className={ICON_BUTTON}
              aria-label={resolved === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              title={resolved === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            >
              {resolved === "dark" ? (
                <IconSun className="text-[1.1rem]" />
              ) : (
                <IconMoon className="text-[1.1rem]" />
              )}
            </button>
          </nav>
        </div>
      </header>

      <main className={cx("flex-1", isSessionRoute ? "" : "pb-16")}>{children}</main>

      <footer className="border-t border-line">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-3 px-4 py-7 text-xs text-faint sm:flex-row sm:px-6">
          <p className="flex items-center gap-2.5">
            <span className="font-display text-sm font-semibold tracking-tight text-fg">
              Hand<span className="text-accent">off</span>
            </span>
            <span className="h-3 w-px bg-line" aria-hidden="true" />
            <span>Move files. No limits.</span>
          </p>
          <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
            <span>An open source project by FOSI</span>
            <span className="hidden h-3 w-px bg-line sm:inline-block" aria-hidden="true" />
            <span>No accounts. No cloud uploads.</span>
          </p>
        </div>
      </footer>
    </div>
  );
}
