import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SETTINGS_STORAGE_KEY,
  applyTheme,
  resolveTheme,
  useSettingsStore,
} from "../src/stores/settingsStore";

function stubMatchMedia(matchesLight: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: matchesLight && query.includes("light"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe("settings store", () => {
  beforeEach(() => {
    localStorage.clear();
    document.head.innerHTML = "";
    document.documentElement.removeAttribute("data-theme");
    useSettingsStore.setState({ theme: "dark", displayName: "", keepScreenAwake: true });
  });

  it("starts from privacy-friendly defaults", () => {
    const state = useSettingsStore.getState();
    expect(state.theme).toBe("dark");
    expect(state.displayName).toBe("");
    expect(state.keepScreenAwake).toBe(true);
  });

  it("truncates display names to 40 characters", () => {
    useSettingsStore.getState().setDisplayName("x".repeat(80));
    expect(useSettingsStore.getState().displayName).toHaveLength(40);
  });

  it("persists preferences under the documented key", () => {
    useSettingsStore.getState().setTheme("light");
    useSettingsStore.getState().setDisplayName("My Laptop");
    useSettingsStore.getState().setKeepScreenAwake(false);

    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!) as { state: Record<string, unknown> };
    expect(parsed.state.theme).toBe("light");
    expect(parsed.state.displayName).toBe("My Laptop");
    expect(parsed.state.keepScreenAwake).toBe(false);
    // Functions must never be persisted.
    expect(Object.keys(parsed.state).sort()).toEqual(["displayName", "keepScreenAwake", "theme"]);
  });

  it("resolves explicit and system themes", () => {
    expect(resolveTheme("dark")).toBe("dark");
    expect(resolveTheme("light")).toBe("light");
    stubMatchMedia(true);
    expect(resolveTheme("system")).toBe("light");
    stubMatchMedia(false);
    expect(resolveTheme("system")).toBe("dark");
  });

  it("applies the theme to the document and theme-color meta tag", () => {
    const meta = document.createElement("meta");
    meta.setAttribute("name", "theme-color");
    document.head.appendChild(meta);

    applyTheme("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(meta.getAttribute("content")).toBe("#f4f6f9");

    applyTheme("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(meta.getAttribute("content")).toBe("#07090d");

    stubMatchMedia(true);
    applyTheme("system");
    expect(document.documentElement.dataset.theme).toBe("light");
  });
});
