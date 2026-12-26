/**
 * Every setting the command palette finds has a field anchor on its page
 * (#8736), and a jump to one scrolls to it, focuses its control and highlights
 * it briefly. The palette side (Enter passes the anchor) is covered in
 * `CommandPalette.ranking.test.tsx`.
 */
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { paletteSettings } from "@/components/CommandPalette/paletteSettings";
import { SettingsPanel } from "./SettingsPanel";
import {
  SETTINGS_ANCHOR_FLASH_ATTR,
  SETTINGS_ANCHOR_FLASH_MS,
  settingAnchor,
} from "./settingsAnchors";
import { CATEGORIES } from "./settingsRegistry";

vi.mock("@/themes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendWarn: vi.fn(),
}));

vi.mock("@/utils/shell-detection", () => ({
  detectAvailableShells: vi.fn().mockResolvedValue([]),
  getWslDistroName: vi.fn(() => null),
}));

const { invoke } = await import("@tauri-apps/api/core");
const mockedInvoke = vi.mocked(invoke);

/**
 * Settings whose field renders only on one platform or in one state, so a
 * default test render cannot show them. Each says where its anchor is set.
 */
const NOT_RENDERED_HERE: Record<string, string> = {
  // KeyboardBehaviourFields: macOS only (the ⌘ key).
  remoteDesktopCommandKey: "macOS only",
  // ShellIntegrationSettings: the Linux file-manager toggles.
  shellIntegrationLinux: "Linux only",
};

/** How long the lazy Editor page may take to render on a loaded CI runner. */
const LAZY_PAGE_TIMEOUT_MS = 10_000;

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SettingsPanel tabId="settings-anchor-test" isVisible={true} />
      </TooltipProvider>
    );
  });
}

/** Let effects, lazy pages and mocked promises settle. */
async function settle() {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function anchorEl(anchor: string): HTMLElement | null {
  return (
    Array.from(container.querySelectorAll<HTMLElement>("[data-settings-anchor]")).find(
      (el) => el.dataset.settingsAnchor === anchor
    ) ?? null
  );
}

setupSettingsRegion();

describe("Settings field anchors (#8736)", () => {
  let originalScroll: typeof Element.prototype.scrollIntoView;
  let scrolled: Element[];

  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    scrolled = [];
    originalScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    });
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "get_app_info") return Promise.resolve({ version: "0.0.0", gitHash: "abc" });
      // Every list (trust stores, plugins, publishers, imports) starts empty.
      if (/list|discover/.test(cmd)) return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Element.prototype.scrollIntoView = originalScroll;
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("lands on Scrollback buffer: scrolled to, its control focused, highlighted briefly", async () => {
    vi.useFakeTimers();
    act(() =>
      useAppStore.getState().openSettingsTab({
        category: "terminal",
        section: settingAnchor("scrollbackBuffer"),
      })
    );
    render();
    await act(async () => {});

    const field = anchorEl(settingAnchor("scrollbackBuffer"));
    expect(field).not.toBeNull();
    expect(field?.textContent).toContain("Scrollback buffer");
    expect(scrolled).toContain(field);
    expect(field?.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.matches("input, select, button, [role=combobox]")).toBe(true);
    expect(field?.hasAttribute(SETTINGS_ANCHOR_FLASH_ATTR)).toBe(true);

    act(() => {
      vi.advanceTimersByTime(SETTINGS_ANCHOR_FLASH_MS);
    });
    expect(field?.hasAttribute(SETTINGS_ANCHOR_FLASH_ATTR)).toBe(false);
  });

  it("highlights a link's jump the same way: Appearance to Interface size", async () => {
    act(() =>
      useAppStore.getState().openSettingsTab({
        category: "accessibility",
        section: settingAnchor("interfaceZoom"),
      })
    );
    render();
    await settle();

    const field = anchorEl(settingAnchor("interfaceZoom"));
    expect(field?.hasAttribute(SETTINGS_ANCHOR_FLASH_ATTR)).toBe(true);
    expect(field?.contains(document.activeElement)).toBe(true);
  });

  // The guard: a palette hit whose anchor is missing would land at the top of
  // its page again, without a word.
  it("has an anchor on its page for every setting the palette lists", async () => {
    // Experimental on, so the gated settings (RDP) are listed and rendered too.
    seedSettings({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
      experimentalFeaturesEnabled: true,
    });
    // An unlocked master-password store, so every Passwords setting shows.
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    // Load the lazy Editor page's module up front, so its React.lazy resolves
    // from the module cache instead of racing a cold import under load.
    await import("./EditorSettingsSection");
    render();
    await settle();

    const missing: string[] = [];
    for (const { id: category } of CATEGORIES) {
      act(() => useAppStore.getState().openSettingsTab({ category }));
      await settle();
      // The Editor page loads lazily: wait for it rather than miss its anchors.
      // Its module is imported before the render, and the wait allows for a
      // loaded runner: vi.waitFor's 1 s default ran out on Windows CI.
      if (category === "editor") {
        await vi.waitFor(
          () => expect(anchorEl(settingAnchor("fileLanguageMappings"))).not.toBeNull(),
          { timeout: LAZY_PAGE_TIMEOUT_MS, interval: 50 }
        );
      }
      for (const setting of paletteSettings(true)) {
        if (setting.category !== category) continue;
        const id = setting.key.replace(/^setting:/, "");
        if (id in NOT_RENDERED_HERE) continue;
        expect(setting.anchor).toBe(settingAnchor(id));
        if (!anchorEl(setting.anchor)) missing.push(`${category}: ${id} (${setting.anchor})`);
      }
    }
    expect(missing).toEqual([]);
  }, 30_000);

  it("keeps the not-rendered list honest: each is still a palette setting", () => {
    const ids = new Set(paletteSettings(true).map((s) => s.key.replace(/^setting:/, "")));
    expect(Object.keys(NOT_RENDERED_HERE).filter((id) => !ids.has(id))).toEqual([]);
  });
});
