/**
 * One shortcut search (#9143): a Settings search that reads as keys offers
 * "Find ‘Shift+Cmd+P’ in Keyboard shortcuts" instead of a dead end, and every
 * hand-off to the Keyboard page (Find, Show all, Browse keyboard shortcuts,
 * the overlay's Edit shortcuts…) carries the search, so the table shows what
 * the user searched for.
 */
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { clearOverrides } from "@/services/keybindings";
import { SettingsPanel } from "./SettingsPanel";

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

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SettingsPanel tabId="settings-handoff-tab" isVisible={true} />
      </TooltipProvider>
    );
  });
}

/** Search the Settings bar and let the mounted sections' loads settle. */
async function search(query: string) {
  const input = container.querySelector<HTMLInputElement>(".settings-search input");
  if (!input) throw new Error("search input not found");
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    await Promise.resolve();
  });
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const keyboardSearch = () =>
  container.querySelector<HTMLInputElement>("[data-testid='keyboard-settings-search']");
const keyboardRows = () =>
  Array.from(
    container.querySelectorAll<HTMLElement>("[data-testid^='keybinding-row-']"),
    (row) => row.dataset.testid?.replace("keybinding-row-", "") ?? ""
  );
const navItem = (id: string) => container.querySelector(`[data-testid='settings-nav-${id}']`);

setupSettingsRegion();

describe("SettingsPanel — shortcut search hand-offs (#9143)", () => {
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
      if (cmd === "rdp_trust_list" || cmd === "ssh_trust_list") return Promise.resolve([]);
      if (cmd.startsWith("list_")) return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    clearOverrides();
  });

  function onPlatform(userAgent: string) {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  }

  it.each([
    { query: "⌘⇧P", ua: MAC, keys: "Shift+Cmd+P", row: "command-palette" },
    { query: "cmd shift p", ua: MAC, keys: "Shift+Cmd+P", row: "command-palette" },
    { query: "Strg+K", ua: WINDOWS, keys: "Ctrl+K", row: "clear-terminal" },
    { query: "Option", ua: MAC, keys: "Option", row: "toggle-pin-tab" },
  ])(
    "offers to find '$query' in Keyboard shortcuts, and the table finds $row",
    async ({ query, ua, keys, row }) => {
      onPlatform(ua);
      await render();
      await search(query);
      expect(byTestId("settings-no-results")).toBeNull();
      const find = byTestId("settings-shortcut-results-find-key");
      expect(find?.textContent).toBe(`Find ‘${keys}’ in Keyboard shortcuts`);
      expect(navItem("keyboard")?.className).not.toContain("settings-nav__item--dimmed");

      act(() => find?.click());
      expect(navItem("keyboard")?.getAttribute("aria-selected")).toBe("true");
      expect(keyboardSearch()?.value).toBe(query);
      expect(keyboardRows()).toContain(row);
    }
  );

  it("offers no key hand-off for a search of words", async () => {
    await render();
    await search("toggle sidebar");
    expect(byTestId("settings-shortcut-result-toggle-sidebar")).not.toBeNull();
    expect(byTestId("settings-shortcut-results-find-key")).toBeNull();
  });

  it("Show all N shortcuts carries the search, and the table shows those N", async () => {
    await render();
    await search("switch");
    const all = byTestId("settings-shortcut-results-all");
    const count = Number(/Show all (\d+) shortcuts/.exec(all?.textContent ?? "")?.[1]);
    expect(count).toBeGreaterThan(8);

    act(() => all?.click());
    expect(keyboardSearch()?.value).toBe("switch");
    expect(keyboardRows()).toHaveLength(count);
  });

  it.each(["cheat sheet", "print", "pdf"])(
    "finds the Keyboard page's cheat sheet by '%s'",
    async (query) => {
      await render();
      await search(query);
      expect(byTestId("settings-result-path-keyboard")).not.toBeNull();
    }
  );

  it("Browse keyboard shortcuts carries the search", async () => {
    await render();
    await search("zzz-no-such-shortcut");
    act(() => byTestId("settings-no-results-shortcuts")?.click());
    expect(navItem("keyboard")?.getAttribute("aria-selected")).toBe("true");
    expect(keyboardSearch()?.value).toBe("zzz-no-such-shortcut");
  });

  it("the overlay's Edit shortcuts… opens the table with the overlay's search", async () => {
    onPlatform(MAC);
    await render();
    act(() =>
      useAppStore.getState().openSettingsTab({ category: "keyboard", shortcutSearch: "⌘⇧P" })
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(navItem("keyboard")?.getAttribute("aria-selected")).toBe("true");
    expect(keyboardSearch()?.value).toBe("⌘⇧P");
    expect(keyboardRows()).toContain("command-palette");
    expect(useAppStore.getState().pendingSettingsShortcutSearch).toBeNull();
  });

  it("the overlay's unset link opens the table filtered to Not set (#9775)", async () => {
    onPlatform(WINDOWS);
    await render();
    act(() =>
      useAppStore.getState().openSettingsTab({
        category: "keyboard",
        shortcutSearch: "",
        shortcutUnsetOnly: true,
      })
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(navItem("keyboard")?.getAttribute("aria-selected")).toBe("true");
    expect(byTestId("keyboard-settings-unset-only")?.getAttribute("aria-pressed")).toBe("true");
    expect(keyboardRows()).toContain("new-connection");
    expect(keyboardRows()).not.toContain("toggle-sidebar");
  });
});
