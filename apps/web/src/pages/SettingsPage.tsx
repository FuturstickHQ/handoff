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

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; icon: ReactNode; preview: ReactNode }> = [
  {
    value: "dark",
    label: "Dark",
    icon: <IconMoon />,
    preview: (
      <span className="flex h-16 w-full flex-col justify-between rounded-xl border border-white/10 bg-[#0b0f16] p-2.5">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-[#7cf5c4]" />
          <span className="h-1.5 w-8 rounded-full bg-white/25" />
        </span>
        <span className="block space-y-1">
          <span className="block h-1.5 w-4/5 rounded-full bg-white/15" />
          <span className="block h-1.5 w-3/5 rounded-full bg-white/10" />
        </span>
      </span>
    ),
  },
  {
    value: "light",
    label: "Light",
    icon: <IconSun />,
    preview: (
      <span className="flex h-16 w-full flex-col justify-between rounded-xl border border-black/10 bg-[#f4f7fb] p-2.5">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-[#087a5a]" />
          <span className="h-1.5 w-8 rounded-full bg-black/25" />
        </span>
        <span className="block space-y-1">
          <span className="block h-1.5 w-4/5 rounded-full bg-black/15" />
          <span className="block h-1.5 w-3/5 rounded-full bg-black/10" />
        </span>
      </span>
    ),
  },
  {
    value: "system",
    label: "System",
    icon: <IconMonitor />,
    preview: (
      <span className="flex h-16 w-full overflow-hidden rounded-xl border border-line">
        <span className="flex w-1/2 flex-col justify-between bg-[#0b0f16] p-2">
          <span className="h-2 w-2 rounded-full bg-[#7cf5c4]" />
          <span className="h-1.5 w-4/5 rounded-full bg-white/20" />
        </span>
        <span className="flex w-1/2 flex-col justify-between bg-[#f4f7fb] p-2">
          <span className="h-2 w-2 rounded-full bg-[#087a5a]" />
          <span className="h-1.5 w-4/5 rounded-full bg-black/20" />
        </span>
      </span>
    ),
  },
];

interface StoredInfo {
  count: number;
  bytes: number;
}

function SettingsSection({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <Card className="p-5 sm:p-7">
      <div className="flex items-start gap-3.5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-2/70 text-lg text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          {icon}
        </span>
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold tracking-tight text-fg">{title}</h2>
          {description && <p className="mt-1 text-sm leading-relaxed text-muted">{description}</p>}
        </div>
      </div>
      <div className="mt-5">{children}</div>
    </Card>
  );
}

export function SettingsPage() {
  useDocumentTitle("Settings · Handoff");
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
      setClearError("Could not clear local transfer data. Close other Handoff tabs and try again.");
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-10 sm:px-6 sm:pt-16">
      <div>
        <Eyebrow>Settings</Eyebrow>
        <h1 className="mt-3 font-display text-3xl font-semibold tracking-tight text-fg sm:text-4xl">
          Preferences &amp; local data
        </h1>
        <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted">
          Settings are stored only in this browser. Handoff has no account system and does not sync
          preferences anywhere.
        </p>
      </div>

      <div className="mt-9 flex flex-col gap-4">
        {/* ───────────── Appearance ───────────── */}
        <SettingsSection
          icon={<IconSun />}
          title="Appearance"
          description="Choose how Handoff looks on this device."
        >
          <div className="grid grid-cols-3 gap-2.5 sm:gap-3" role="radiogroup" aria-label="Theme">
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
                    "group flex flex-col gap-2.5 rounded-2xl border p-2.5 text-sm font-medium transition-all duration-200 sm:p-3",
                    active
                      ? "border-accent/50 bg-accent-soft text-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_14px_30px_-18px_var(--c-accent)]"
                      : "border-line bg-surface-2/40 text-muted hover:-translate-y-px hover:border-line-strong hover:text-fg",
                  )}
                >
                  {option.preview}
                  <span className="flex items-center justify-center gap-1.5 pb-0.5">
                    <span className={cx("text-base", active ? "text-accent" : "text-muted")}>
                      {option.icon}
                    </span>
                    {option.label}
                  </span>
                </button>
              );
            })}
          </div>
        </SettingsSection>

        {/* ───────────── Device identity ───────────── */}
        <SettingsSection
          icon={<IconDevices />}
          title="Device name"
          description="Shown to the other device when you pair, so they can recognise who is asking to connect. It is not saved on any server after the session ends."
        >
          <label htmlFor="display-name" className="text-[0.68rem] font-semibold uppercase tracking-[0.18em] text-faint">
            Display name
          </label>
          <input
            id="display-name"
            type="text"
            maxLength={40}
            value={displayName}
            placeholder={automaticDeviceName()}
            onChange={(event) => setDisplayName(event.target.value)}
            className="mt-2 h-12 w-full rounded-xl border border-line-strong bg-surface-2/70 px-3.5 text-sm text-fg shadow-[inset_0_1px_2px_rgba(0,0,0,0.16)] transition-all placeholder:text-faint focus:border-accent/70 focus:outline-none focus:ring-4 focus:ring-accent/15"
            data-testid="display-name-input"
          />
          <p className="mt-2 text-xs leading-relaxed text-faint">
            Leave blank to use the automatic label “{automaticDeviceName()}”. Changes apply to new
            sessions.
          </p>
        </SettingsSection>

        {/* ───────────── Transfer behaviour ───────────── */}
        <SettingsSection
          icon={<IconMonitor />}
          title="Keep screen awake during transfers"
          description="Asks your browser to keep the screen on while you are paired, so a phone does not lock mid-transfer. Uses the Screen Wake Lock API where available and is silently ignored elsewhere."
        >
          <div className="flex items-center justify-between gap-4 rounded-2xl border border-line bg-surface-2/40 px-4 py-3">
            <span className="text-sm text-muted">
              {keepScreenAwake ? "Screen will stay awake while paired." : "Screen follows your device's normal sleep settings."}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={keepScreenAwake}
              aria-label="Keep screen awake during transfers"
              onClick={() => setKeepScreenAwake(!keepScreenAwake)}
              className={cx(
                "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-200",
                keepScreenAwake
                  ? "border-accent/50 bg-accent shadow-[0_0_18px_-4px_var(--c-accent)]"
                  : "border-line-strong bg-surface-3",
              )}
            >
              <span
                className={cx(
                  "inline-block h-5 w-5 rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,0.35)] transition-transform duration-200",
                  keepScreenAwake ? "translate-x-6" : "translate-x-1",
                )}
              />
            </button>
          </div>
        </SettingsSection>

        {/* ───────────── Local data ───────────── */}
        <SettingsSection
          icon={<IconTrash />}
          title="Local transfer data"
          description="Incoming files are held in this browser's IndexedDB until you save them and choose “Done — remove copies”, leave the session, or they expire after 72 hours."
        >
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface-2/50 px-4 py-3.5">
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
        </SettingsSection>

        {/* ───────────── Privacy ───────────── */}
        <SettingsSection
          icon={<IconLock />}
          title="What this browser stores"
        >
          <ul className="flex flex-col gap-3 text-sm">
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
              <li
                key={item.title}
                className="flex items-start gap-3 rounded-2xl border border-line bg-surface-2/40 p-3.5"
              >
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-accent/20 bg-accent-soft text-base text-accent">
                  {item.icon}
                </span>
                <div>
                  <p className="font-medium text-fg">{item.title}</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-muted">{item.text}</p>
                </div>
              </li>
            ))}
          </ul>
        </SettingsSection>

        {/* ───────────── About ───────────── */}
        <Card className="card-sheen p-5 sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold tracking-tight text-fg">
                About Handoff
              </h2>
              <p className="mt-1 text-sm text-muted">
                Version 0.1.0 · An open source project by FOSI · Licensed under Apache-2.0
              </p>
            </div>
            <span className="rounded-full border border-accent/25 bg-accent-soft px-3 py-1 text-xs font-medium text-accent">
              Move files. No limits.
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
