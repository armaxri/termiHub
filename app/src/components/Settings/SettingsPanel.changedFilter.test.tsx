import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import type { AppSettings } from "@/types/connection";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { publishNativePluginsEnabled } from "./nativePluginGateState";
import { getPlatform } from "@/utils/platform";
import { SettingsPanel } from "./SettingsPanel";

/**
 * The "changed" search (#7920) lists exactly the settings that show
 * "Reset to default", and nothing once they are reset.
 */

vi.mock("@/themes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

// The Editor page's lazy Monaco/Shiki chunk is not under test here (#6548).
vi.mock("./EditorSettingsSection", () => ({ EditorSettingsSection: () => null }));

vi.mock("@/utils/shell-detection", () => ({
  detectAvailableShells: vi.fn().mockResolvedValue([]),
  getWslDistroName: vi.fn(() => null),
}));

const { invoke } = await import("@tauri-apps/api/core");
const mockedInvoke = vi.mocked(invoke);

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SettingsPanel tabId="settings-changed-tab" isVisible={true} />
      </TooltipProvider>
    );
  });
}

function search(query: string) {
  const input = container.querySelector<HTMLInputElement>(".settings-search input");
  if (!input) throw new Error("search input not found");
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/**
 * Search, then let the mounted sections' async loads settle inside act(). A
 * query that matches General mounts its log-path and shell lookups, whose
 * late state updates would otherwise each log an act() warning.
 */
async function searchSettled(query: string) {
  search(query);
  await act(async () => {
    await Promise.resolve();
  });
}

function navItem(id: string): HTMLElement | null {
  return container.querySelector(`[data-testid='settings-nav-${id}']`);
}

setupSettingsRegion();

function results(): HTMLElement {
  const content = container.querySelector<HTMLElement>(".settings-panel__content");
  if (!content) throw new Error("settings content not found");
  return content;
}

function resetButtons(): HTMLButtonElement[] {
  return [...results().querySelectorAll<HTMLButtonElement>(".settings-default-marker__reset")];
}

/** Every change a develop Settings page marks, each away from its default. */
const CHANGES: Partial<AppSettings> = {
  theme: "light",
  fontSize: 16,
  lineHeight: 1.2,
  fontFamily: "Menlo",
  cursorBlink: false,
  cursorStyle: "bar",
  scrollbackBuffer: 5000,
  combineEmoji: true,
  terminalInlineImages: false,
  defaultHorizontalScrolling: true,
  defaultX11Forwarding: true,
  fileBrowserEnabled: false,
  screenReaderMode: true,
  reduceMotion: "on",
  strongerTerminalContrast: true,
  sessionHistoryEnabled: false,
  showRecentSessions: false,
  experimentalFeaturesEnabled: true,
  closeLiveSessionConfirm: "never",
  // The pages that used to compute their own default (#7925).
  confirmCloseBackgroundTab: true,
  warnMultiLinePaste: false,
  confirmUndoableDelete: false,
  warnLargePortScan: false,
  warnLargePingSweep: false,
  pluginUpdateCheckEnabled: true,
  terminalKeyPassthrough: false,
  editorShortcutDelegation: false,
  // The opposite of this platform's default, and stop-when-idle beside it.
  provideXServerAutomatically: getPlatform() !== "windows",
  stopXServerWhenIdle: false,
  updates: { autoCheck: false },
  // The security switches that had no marker (#8402).
  workflowLocalProcessEnabled: true,
  frontendPluginsEnabled: true,
  shellIntegration: {
    entries: [],
    fallback: "systemDefaultShell",
    openInNewWindow: true,
    registered: false,
    linuxFileManagers: { nautilus: false, kde: false, thunar: false },
    firstLaunchBannerDismissed: false,
  },
};

/**
 * The markers CHANGES moves off their default: one per key, plus Cursor blink
 * again on Accessibility, and the file-manager integration's two fields.
 */
const CHANGED_MARKERS = Object.keys(CHANGES).length + 1 + 1;

describe("SettingsPanel — the changed filter (#7920)", () => {
  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    useAppStore.setState(useAppStore.getInitialState());

    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "get_app_info") return Promise.resolve({ version: "0.0.0", gitHash: "abc" });
      if (cmd.startsWith("list_")) return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("says every setting is at its default when nothing is changed", async () => {
    await render();
    await searchSettled("changed");
    expect(container.querySelector("[data-testid='settings-no-results']")?.textContent).toContain(
      "Every setting is at its default."
    );
    expect(container.querySelector("[data-testid='settings-no-results-shortcuts']")).toBeNull();
  });

  it("lists one changed switch, and nothing once it is reset", async () => {
    await render();
    await act(async () => seedSettings({ combineEmoji: true }));
    await searchSettled("changed");
    expect(
      container.querySelector("[data-testid='settings-terminal-combine-emoji']")
    ).not.toBeNull();
    expect(resetButtons()).toHaveLength(1);
    expect(navItem("terminal")?.className).not.toContain("settings-nav__item--dimmed");
    expect(navItem("general")?.className).toContain("settings-nav__item--dimmed");

    await act(async () => resetButtons()[0].click());
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector("[data-testid='settings-terminal-combine-emoji']")).toBeNull();
    expect(container.querySelector("[data-testid='settings-no-results']")).not.toBeNull();
  });

  it("lists exactly the settings that show Reset to default", async () => {
    await render();
    await act(async () => seedSettings(CHANGES));
    await searchSettled("modified");
    // No listed setting is at its default…
    expect(results().querySelectorAll(".settings-default-marker__tag")).toHaveLength(0);
    // …and each changed setting offers its reset. Cursor blink shows on
    // Terminal and on Accessibility, so it counts twice.
    expect(resetButtons()).toHaveLength(CHANGED_MARKERS);
  });

  it("lists a changed theme without the custom theme rows, which are not settings (#9434)", async () => {
    await render();
    await act(async () => seedSettings({ theme: "light" }));
    await searchSettled("changed");
    expect(container.querySelector("[data-testid='appearance-theme-select']")).not.toBeNull();
    expect(container.querySelector("[data-testid='appearance-theme-new']")).toBeNull();
    expect(container.querySelector("[data-testid='appearance-theme-import']")).toBeNull();
  });

  it("narrows the changed settings by the other words", async () => {
    await render();
    await act(async () => seedSettings({ cursorBlink: false, fontSize: 16 }));
    await searchSettled("changed font");
    expect(resetButtons()).toHaveLength(1);
    expect(container.querySelector("[data-testid='settings-font-size-reset']")).not.toBeNull();
  });

  it("lists the native-plugin switch, kept outside the settings, once it is on (#8402)", async () => {
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "get_native_plugin_trust")
        return Promise.resolve({ enabled: true, disclosure: "d", acknowledged: [] });
      if (cmd.startsWith("list_")) return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
    await render();
    await searchSettled("changed");
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(
      container.querySelector("[data-testid='settings-native-plugins-enabled-reset']")
    ).not.toBeNull();
    expect(navItem("plugins")?.className).not.toContain("settings-nav__item--dimmed");
    publishNativePluginsEnabled(false);
  });
});
