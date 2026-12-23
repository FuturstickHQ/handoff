import type { ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { applyTheme, resolveTheme, useSettingsStore } from "../stores/settingsStore";
import { Logo, IconMoon, IconSettings, IconSun } from "./icons";
import { cx } from "./ui";

const NAV_LINKS = [
  { to: "/pair", label: "Send" },
  { to: "/receive", label: "Receive" },
];

function navClass({ isActive }: { isActive: boolean }): string {
  return cx(
    "rounded-xl px-3 py-1.5 text-sm font-medium transition-colors",
    isActive ? "bg-surface-2 text-fg" : "text-muted hover:text-fg",
  );
}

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

  return (
    <div className="relative flex min-h-dvh flex-col">
      <div className="app-backdrop" aria-hidden="true" />

      <header className="sticky top-0 z-30 border-b border-line bg-bg/70 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <Link to="/" className="shrink-0 rounded-xl" aria-label="FOSI Drop home">
            <Logo />
          </Link>

          <nav className="flex items-center gap-1" aria-label="Main navigation">
            {NAV_LINKS.map((link) => (
              <NavLink key={link.to} to={link.to} className={navClass}>
                {link.label}
              </NavLink>
            ))}
            <span className="mx-1 hidden h-5 w-px bg-line sm:block" aria-hidden="true" />
            <Link
              to="/settings"
              className={cx(
                "inline-flex h-9 w-9 items-center justify-center rounded-xl transition-colors",
                location.pathname === "/settings"
                  ? "bg-surface-2 text-fg"
                  : "text-muted hover:bg-surface-2 hover:text-fg",
              )}
              aria-label="Settings"
              title="Settings"
            >
              <IconSettings className="text-[1.15rem]" />
            </Link>
            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-muted transition-colors hover:bg-surface-2 hover:text-fg"
              aria-label={resolved === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              title={resolved === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            >
              {resolved === "dark" ? <IconSun className="text-[1.15rem]" /> : <IconMoon className="text-[1.15rem]" />}
            </button>
          </nav>
        </div>
      </header>

      <main className={cx("flex-1", isSessionRoute ? "" : "pb-16")}>{children}</main>

      <footer className="border-t border-line">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-2 px-4 py-6 text-xs text-faint sm:flex-row sm:px-6">
          <p>
            <span className="font-medium text-muted">FOSI Drop</span> — Your files. Your devices. Directly.
          </p>
          <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
            <span>Built by Futurstick Open Source Initiative</span>
            <span className="hidden h-3 w-px bg-line sm:inline-block" aria-hidden="true" />
            <span>No accounts. No cloud uploads.</span>
          </p>
        </div>
      </footer>
    </div>
  );
}
