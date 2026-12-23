import { useCallback, useEffect, useState, type ReactNode } from "react";
import { formatBytes } from "@fosi-drop/shared";
import { useDocumentTitle } from "../hooks/useDocumentTitle";
import { ConfirmDialog } from "../components/ConfirmDialog";
import {
  IconAlert,
  IconCheck,
  IconCheckCircle,
  IconDevices,
  IconLock,
  IconMonitor,
  IconMoon,
  IconSun,
  IconTrash,
} from "../components/icons";
import { Button, Card, Eyebrow, Notice, cx } from "../components/ui";
import { getTransferStore } from "../lib/transferStore";
import {
  applyTheme,
  automaticDeviceName,
  useSettingsStore,
  type ThemePreference,
} from "../stores/settingsStore";

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; icon: ReactNode }> = [
  { value: "dark", label: "Dark", icon: <IconMoon /> },
  { value: "light", label: "Light", icon: <IconSun /> },
  { value: "system", label: "System", icon: <IconMonitor /> },
];

interface StoredInfo {
  count: number;
  bytes: number;
}

export function SettingsPage() {
  useDocumentTitle("Settings · FOSI Drop");
  const theme = useSettingsStore((state) => state.theme);
  const displayName = useSettingsStore((state) => state.displayName);
  const keepScreenAwake = useSettingsStore((state) => state.keepScreenAwake);
  const setTheme = useSettingsStore((state) => state.setTheme);
  const setDisplayName = useSettingsStore((state) => state.setDisplayName);
  const setKeepScreenAwake = useSettingsStore((state) => state.setKeepScreenAwake);

  const [stored, setStored] = useState<StoredInfo | null>(null);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearedNotice, setClearedNotice] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const refreshStored = useCallback(async () => {
    try {
      const store = getTransferStore();
      const transfers = await store.listTransfers();
      let bytes = 0;
      for (const transfer of transfers) {
        for (const file of transfer.manifest.files) bytes += file.size;
      }
      setStored({ count: transfers.length, bytes });
    } catch {
      setStored(null);
    }
  }, []);

  useEffect(() => {
    void refreshStored();
  }, [refreshStored]);

  const chooseTheme = (next: ThemePreference) => {
    setTheme(next);
    applyTheme(next);
  };

  const clearLocalData = async () => {
    setClearing(true);
    setClearError(null);
    try {
      await getTransferStore().deleteAll();
      setConfirmClear(false);
      setClearedNotice(true);
      await refreshStored();
    } catch {
      setClearError("Could not clear local transfer data. Close other FOSI Drop tabs and try again.");
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-10 sm:px-6 sm:pt-14">
      <div>
        <Eyebrow>Settings</Eyebrow>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-fg">
          Preferences &amp; local data
        </h1>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
          Settings are stored only in this browser. FOSI Drop has no account system and does not sync
          preferences anywhere.
        </p>
      </div>

      <div className="mt-8 flex flex-col gap-4">
        {/* ───────────── Appearance ───────────── */}
        <Card className="p-5 sm:p-6">
          <h2 className="font-display text-base font-semibold tracking-tight text-fg">Appearance</h2>
          <p className="mt-1 text-sm text-muted">Choose how FOSI Drop looks on this device.</p>
          <div className="mt-4 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Theme">
            {THEME_OPTIONS.map((option) => {
              const active = theme === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => chooseTheme(option.value)}
                  className={cx(
                    "flex flex-col items-center gap-2 rounded-2xl border px-3 py-4 text-sm font-medium transition-all",
                    active
                      ? "border-accent/50 bg-accent-soft text-fg"
                      : "border-line bg-surface-2/40 text-muted hover:border-line-strong hover:text-fg",
                  )}
                >
                  <span className={cx("text-xl", active ? "text-accent" : "text-muted")}>
                    {option.icon}
                  </span>
                  {option.label}
                </button>
              );
            })}
          </div>
        </Card>

        {/* ───────────── Device identity ───────────── */}
        <Card className="p-5 sm:p-6">
          <h2 className="font-display text-base font-semibold tracking-tight text-fg">
            Device name
          </h2>
          <p className="mt-1 text-sm text-muted">
            Shown to the other device when you pair, so they can recognise who is asking to connect.
            It is not saved on any server after the session ends.
          </p>
          <div className="mt-4">
            <label htmlFor="display-name" className="text-xs font-medium text-muted">
              Display name
            </label>
            <input
              id="display-name"
              type="text"
              maxLength={40}
              value={displayName}
              placeholder={automaticDeviceName()}
              onChange={(event) => setDisplayName(event.target.value)}
              className="mt-1.5 h-11 w-full rounded-xl border border-line-strong bg-surface-2 px-3.5 text-sm text-fg placeholder:text-faint focus:border-accent focus:outline-none"
              data-testid="display-name-input"
            />
            <p className="mt-2 text-xs text-faint">
              Leave blank to use the automatic label “{automaticDeviceName()}”. Changes apply to new
              sessions.
            </p>
          </div>
        </Card>

        {/* ───────────── Transfer behaviour ───────────── */}
        <Card className="p-5 sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-semibold tracking-tight text-fg">
                Keep screen awake during transfers
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-muted">
                Asks your browser to keep the screen on while you are paired, so a phone does not lock
                mid-transfer. Uses the Screen Wake Lock API where available and is silently ignored
                elsewhere.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={keepScreenAwake}
              aria-label="Keep screen awake during transfers"
              onClick={() => setKeepScreenAwake(!keepScreenAwake)}
              className={cx(
                "relative mt-1 inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors",
                keepScreenAwake ? "border-accent/40 bg-accent" : "border-line-strong bg-surface-2",
              )}
            >
              <span
                className={cx(
                  "inline-block h-4 w-4 rounded-full bg-white shadow transition-transform",
                  keepScreenAwake ? "translate-x-6" : "translate-x-1",
                )}
              />
            </button>
          </div>
        </Card>

        {/* ───────────── Local data ───────────── */}
        <Card className="p-5 sm:p-6">
          <h2 className="font-display text-base font-semibold tracking-tight text-fg">
            Local transfer data
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-muted">
            Incoming files are held in this browser&apos;s IndexedDB until you save them and choose
            “Done — remove copies”, leave the session, or they expire after 72 hours.
          </p>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface-2/50 px-4 py-3">
            <div className="text-sm">
              {stored === null ? (
                <span className="text-muted">Checking stored transfer data…</span>
              ) : stored.count === 0 ? (
                <span className="text-muted">No temporary transfer data is stored in this browser.</span>
              ) : (
                <span className="text-fg">
                  {stored.count} stored {stored.count === 1 ? "transfer" : "transfers"}{" "}
                  <span className="text-muted">(up to {formatBytes(stored.bytes)})</span>
                </span>
              )}
            </div>
            <Button
              variant="danger"
              size="sm"
              icon={<IconTrash />}
              disabled={clearing || (stored?.count ?? 0) === 0}
              onClick={() => setConfirmClear(true)}
            >
              Clear stored transfers
            </Button>
          </div>

          {clearedNotice && (
            <Notice tone="ok" icon={<IconCheckCircle />} className="mt-3">
              Temporary transfer data was cleared from this browser.
            </Notice>
          )}
          {clearError && (
            <Notice tone="danger" icon={<IconAlert />} className="mt-3">
              {clearError}
            </Notice>
          )}
        </Card>

        {/* ───────────── Privacy ───────────── */}
        <Card className="p-5 sm:p-6">
          <h2 className="font-display text-base font-semibold tracking-tight text-fg">
            What this browser stores
          </h2>
          <ul className="mt-4 flex flex-col gap-3 text-sm">
            {[
              {
                icon: <IconLock />,
                title: "Settings",
                text: "Theme, device name, and screen-awake preference in localStorage. Never sent anywhere except your display name, which is shared with the paired device.",
              },
              {
                icon: <IconDevices />,
                title: "Session credentials",
                text: "The pairing token or code and session credentials in sessionStorage. They are cleared when the tab closes or the session ends.",
              },
              {
                icon: <IconCheck />,
                title: "Received file chunks",
                text: "Temporary copies in IndexedDB while you receive and until you save and remove them. Nothing is stored on the server.",
              },
            ].map((item) => (
              <li key={item.title} className="flex items-start gap-3">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-2 text-base text-accent">
                  {item.icon}
                </span>
                <div>
                  <p className="font-medium text-fg">{item.title}</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-muted">{item.text}</p>
                </div>
              </li>
            ))}
          </ul>
        </Card>

        {/* ───────────── About ───────────── */}
        <Card className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold tracking-tight text-fg">
                About FOSI Drop
              </h2>
              <p className="mt-1 text-sm text-muted">
                Version 0.1.0 · Built by Futurstick Open Source Initiative · Licensed under AGPL-3.0
              </p>
            </div>
            <span className="rounded-full border border-line bg-surface-2 px-3 py-1 text-xs font-medium text-muted">
              Your files. Your devices. Directly.
            </span>
          </div>
        </Card>
      </div>

      <ConfirmDialog
        open={confirmClear}
        title="Clear stored transfer data?"
        description="This removes all temporary received-file chunks from this browser's IndexedDB. Files you already saved to disk are not affected. An active session, if any, is not changed."
        confirmLabel="Clear data"
        busy={clearing}
        onConfirm={() => void clearLocalData()}
        onCancel={() => setConfirmClear(false)}
      />
    </div>
  );
}
