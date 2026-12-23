import { create } from "zustand";
import { persist } from "zustand/middleware";
import { detectCoarseDevice } from "@fosi-drop/shared";

export type ThemePreference = "dark" | "light" | "system";

export interface SettingsState {
  theme: ThemePreference;
  /** Empty means "use the automatic device label". */
  displayName: string;
  keepScreenAwake: boolean;
  setTheme(theme: ThemePreference): void;
  setDisplayName(name: string): void;
  setKeepScreenAwake(enabled: boolean): void;
}

export const SETTINGS_STORAGE_KEY = "fosi-drop-settings";

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      theme: "dark",
      displayName: "",
      keepScreenAwake: true,
      setTheme: (theme) => set({ theme }),
      setDisplayName: (displayName) => set({ displayName: displayName.slice(0, 40) }),
      setKeepScreenAwake: (keepScreenAwake) => set({ keepScreenAwake }),
    }),
    {
      name: SETTINGS_STORAGE_KEY,
      version: 1,
      partialize: (state) => ({
        theme: state.theme,
        displayName: state.displayName,
        keepScreenAwake: state.keepScreenAwake,
      }),
    },
  ),
);

export function resolveTheme(theme: ThemePreference): "dark" | "light" {
  if (theme === "system") {
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches) {
      return "light";
    }
    return "dark";
  }
  return theme;
}

export function applyTheme(theme: ThemePreference): void {
  if (typeof document === "undefined") return;
  const resolved = resolveTheme(theme);
  document.documentElement.dataset.theme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", resolved === "light" ? "#f4f6f9" : "#07090d");
}

/** Automatic label shown to the other device when no custom name is set. */
export function automaticDeviceName(): string {
  if (typeof navigator === "undefined") return "This device";
  const coarse = detectCoarseDevice(navigator.userAgent, navigator.maxTouchPoints ?? 0);
  if (coarse.browser && coarse.os) return `${coarse.browser} on ${coarse.os}`;
  if (coarse.os) return `${coarse.deviceType === "mobile" ? "Phone" : "Device"} on ${coarse.os}`;
  return "This device";
}

export function resolveDisplayName(): string {
  const custom = useSettingsStore.getState().displayName.trim();
  return (custom || automaticDeviceName()).slice(0, 40);
}
