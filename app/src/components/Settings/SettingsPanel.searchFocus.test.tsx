import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { announce } from "@/services/announcer";
import { SettingsPanel } from "./SettingsPanel";
import { SETTINGS_SEARCH_ANNOUNCE_DELAY_MS } from "./settingsSearchA11y";

/**
 * Reaching the Settings search and hearing its outcome (#7174): opening
 * Settings without a deep link focuses the search, Cmd/Ctrl+F inside Settings
 * focuses it, and the result count is announced politely once typing rests.
 */

vi.mock("@/themes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

vi.mock("./EditorSettingsSection", () => ({ EditorSettingsSection: () => null }));

vi.mock("@/utils/shell-detection", () => ({
  detectAvailableShells: vi.fn().mockResolvedValue([]),
  getWslDistroName: vi.fn(() => null),
}));

vi.mock("@/services/announcer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/announcer")>()),
  announce: vi.fn(),
}));

vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isMac: vi.fn(() => false),
}));

const { invoke } = await import("@tauri-apps/api/core");
const mockedInvoke = vi.mocked(invoke);
const mockedAnnounce = vi.mocked(announce);

let container: HTMLDivElement;
let root: Root;

async function render(isVisible = true) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SettingsPanel tabId="settings-focus-tab" isVisible={isVisible} />
      </TooltipProvider>
    );
  });
}

function searchInput(): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(".settings-search input");
  if (!input) throw new Error("search input not found");
  return input;
}

async function search(query: string) {
  const input = searchInput();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
}

async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
}

function pressFind(target: HTMLElement, init: KeyboardEventInit = { ctrlKey: true }) {
  const event = new KeyboardEvent("keydown", {
    key: "f",
    code: "KeyF",
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

setupSettingsRegion();

describe("SettingsPanel — reaching the search and hearing it (#7174)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockedAnnounce.mockClear();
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
      if (cmd === "rdp_trust_list" || cmd === "ssh_trust_list") return Promise.resolve([]);
      if (cmd.startsWith("list_")) return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  describe("focus on open", () => {
    it("a plain open asks for the search to take focus", () => {
      useAppStore.getState().openSettingsTab();
      expect(useAppStore.getState().pendingSettingsFocusSearch).toBe(true);
      useAppStore.getState().openSettingsTab({ search: "font" });
      expect(useAppStore.getState().pendingSettingsFocusSearch).toBe(true);
    });

    // #9848: only "Browse plugins…" asks the catalog to fetch the index.
    it("records a Browse plugins request only when asked for", () => {
      useAppStore.getState().openSettingsTab({ category: "plugins", section: "plugin-browse" });
      expect(useAppStore.getState().pendingSettingsBrowsePlugins).toBe(false);
      useAppStore.getState().openSettingsTab({
        category: "plugins",
        section: "plugin-browse",
        browsePlugins: true,
      });
      expect(useAppStore.getState().pendingSettingsBrowsePlugins).toBe(true);
      expect(useAppStore.getState().pendingSettingsFocusSearch).toBe(false);
    });

    it("a deep link does not ask for the search", () => {
      useAppStore.getState().openSettingsTab({ category: "keyboard" });
      expect(useAppStore.getState().pendingSettingsFocusSearch).toBe(false);
      useAppStore.getState().openSettingsTab({ category: "plugins", section: "plugin-browse" });
      expect(useAppStore.getState().pendingSettingsFocusSearch).toBe(false);
      useAppStore.getState().openSettingsTab({ pluginId: "p" });
      expect(useAppStore.getState().pendingSettingsFocusSearch).toBe(false);
    });

    it("focuses the search when opened without a deep link, once", async () => {
      useAppStore.setState({ pendingSettingsFocusSearch: true });
      await render();
      expect(document.activeElement).toBe(searchInput());
      expect(useAppStore.getState().pendingSettingsFocusSearch).toBe(false);
    });

    it("focuses the search filled in from the palette", async () => {
      useAppStore.setState({ pendingSettingsFocusSearch: true, pendingSettingsSearch: "scroll" });
      await render();
      expect(searchInput().value).toBe("scroll");
      expect(document.activeElement).toBe(searchInput());
    });

    it("waits until the panel shows before focusing", async () => {
      useAppStore.setState({ pendingSettingsFocusSearch: true });
      await render(false);
      expect(document.activeElement).not.toBe(searchInput());
      await render(true);
      expect(document.activeElement).toBe(searchInput());
    });

    it("leaves focus alone on a deep link", async () => {
      useAppStore.setState({ pendingSettingsCategory: "keyboard" });
      await render();
      expect(document.activeElement).not.toBe(searchInput());
    });
  });

  describe("Cmd/Ctrl+F", () => {
    it("focuses and selects the search from anywhere in Settings", async () => {
      await render();
      await search("font");
      const nav = container.querySelector<HTMLElement>("[data-testid='settings-nav-general']")!;
      nav.focus();
      const select = vi.spyOn(searchInput(), "select");
      const event = pressFind(nav);
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(searchInput());
      expect(select).toHaveBeenCalled();
    });

    it("does not answer to Ctrl+Shift+F", async () => {
      await render();
      const nav = container.querySelector<HTMLElement>("[data-testid='settings-nav-general']")!;
      nav.focus();
      const event = pressFind(nav, { ctrlKey: true, shiftKey: true, key: "F" });
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(nav);
    });

    it("does not reach past Settings", async () => {
      await render();
      const outside = document.createElement("button");
      document.body.appendChild(outside);
      outside.focus();
      const event = pressFind(outside);
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(outside);
      outside.remove();
    });
  });

  describe("result announcement", () => {
    it("announces the count politely once typing rests", async () => {
      await render();
      await search("f");
      await search("fo");
      await search("font");
      await advance(SETTINGS_SEARCH_ANNOUNCE_DELAY_MS - 1);
      expect(mockedAnnounce).not.toHaveBeenCalled();
      await advance(1);
      expect(mockedAnnounce).toHaveBeenCalledTimes(1);
      const [message, politeness] = mockedAnnounce.mock.calls[0];
      expect(message).toMatch(/^\d+ settings? (and \d+ shortcuts? )?match(es)?$/);
      expect(politeness).toBe("polite");
    });

    it("announces that nothing matched", async () => {
      await render();
      await search("zzqqxx-nothing");
      await advance(SETTINGS_SEARCH_ANNOUNCE_DELAY_MS);
      expect(mockedAnnounce).toHaveBeenCalledWith(
        "No settings or shortcuts match “zzqqxx-nothing”.",
        "polite",
        expect.anything()
      );
    });

    it("says nothing found once: the empty state stays silent (#9230)", async () => {
      await render();
      await search("zzqqxx-nothing");
      await advance(SETTINGS_SEARCH_ANNOUNCE_DELAY_MS);
      expect(mockedAnnounce).toHaveBeenCalledTimes(1);
      const noResults = container.querySelector('[data-testid="settings-no-results"]');
      expect(noResults).not.toBeNull();
      const live = [noResults!, ...noResults!.querySelectorAll("*")].filter((el) =>
        el.matches('[role="status"], [role="alert"], [aria-live]')
      );
      expect(live).toEqual([]);
    });

    it("says nothing when the search is cleared", async () => {
      await render();
      await search("font");
      await search("");
      await advance(SETTINGS_SEARCH_ANNOUNCE_DELAY_MS * 2);
      expect(mockedAnnounce).not.toHaveBeenCalled();
    });
  });
});
