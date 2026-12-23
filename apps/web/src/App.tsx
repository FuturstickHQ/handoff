import { lazy, Suspense, useEffect } from "react";
import { Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { Spinner } from "./components/ui";
import { HomePage } from "./pages/HomePage";
import { initSession, useSessionStore } from "./stores/sessionStore";
import { applyTheme, useSettingsStore } from "./stores/settingsStore";

const PairPage = lazy(() => import("./pages/PairPage").then((module) => ({ default: module.PairPage })));
const JoinPage = lazy(() => import("./pages/JoinPage").then((module) => ({ default: module.JoinPage })));
const SessionPage = lazy(() =>
  import("./pages/SessionPage").then((module) => ({ default: module.SessionPage })),
);
const SettingsPage = lazy(() =>
  import("./pages/SettingsPage").then((module) => ({ default: module.SettingsPage })),
);
const ReceivePage = lazy(() =>
  import("./pages/ReceivePage").then((module) => ({ default: module.ReceivePage })),
);
const NotFoundPage = lazy(() =>
  import("./pages/NotFoundPage").then((module) => ({ default: module.NotFoundPage })),
);

function RouteFallback() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center" role="status" aria-label="Loading">
      <Spinner className="h-6 w-6 text-accent" />
    </div>
  );
}

export function App() {
  const theme = useSettingsStore((state) => state.theme);
  const phase = useSessionStore((state) => state.phase);
  const location = useLocation();
  const navigate = useNavigate();

  // Boot the signaling connection and attempt to restore a session from this tab.
  useEffect(() => {
    void initSession();
  }, []);

  // Keep the document theme in sync with the preference, including live system changes.
  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => applyTheme("system");
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [theme]);

  // Once paired, the session screen is the only place to be.
  useEffect(() => {
    if (phase === "paired" && location.pathname !== "/session") {
      navigate("/session", { replace: true });
    }
  }, [phase, location.pathname, navigate]);

  return (
    <AppShell>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/pair" element={<PairPage />} />
          <Route path="/receive" element={<ReceivePage />} />
          <Route path="/join" element={<JoinPage />} />
          <Route path="/session" element={<SessionPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </AppShell>
  );
}
