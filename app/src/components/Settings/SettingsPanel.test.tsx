import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { currentSettingsView } from "@/store/settingsBridge";
import { AppSettings } from "@/types/connection";
import { TooltipProvider } from "@/components/ui";
import { SettingsPanel } from "./SettingsPanel";
import { DEFAULT_SHELL_ANCHOR, IMPORT_FROM_TOOL_ANCHOR } from "./settingsAnchors";
import { REDUCE_MOTION_ATTRIBUTE } from "@/utils/reduceMotion";
import {
  clearOverrides as clearKeybindingOverrides,
  setOverrides as setKeybindingOverrides,
} from "@/services/keybindings";

// Partial mock: Terminal ▸ syntax highlighting reads the real theme colours.
vi.mock("@/themes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

vi.mock("@/utils/shell-detection", () => ({
  detectAvailableShells: vi.fn().mockResolvedValue([]),
  getWslDistroName: vi.fn(() => null),
}));

const { invoke } = await import("@tauri-apps/api/core");
const mockedInvoke = vi.mocked(invoke);

const SPARSE_SETTINGS: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

const FULL_SETTINGS: AppSettings = {
  ...SPARSE_SETTINGS,
  defaultShellIntegration: true,
  defaultX11Forwarding: true,
  provideXServerAutomatically: true,
  stopXServerWhenIdle: true,
  updates: { autoCheck: true },
};

const TAB_ID = "test-settings-tab";

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SettingsPanel tabId={TAB_ID} isVisible={true} />
      </TooltipProvider>
    );
  });
}

/** The shell-hook default, which lives under Terminal ▸ Command marks (#5633). */
function findShellIntegrationCheckbox(): HTMLElement | null {
  selectCategory("terminal");
  return container.querySelector(
    "[data-testid='settings-default-shell-integration']"
  ) as HTMLElement | null;
}

function findProvideXServerCheckbox(): HTMLElement | null {
  return container.querySelector("[data-testid='settings-provide-x-server']") as HTMLElement | null;
}

function findStopXServerIdleCheckbox(): HTMLElement | null {
  return container.querySelector(
    "[data-testid='settings-stop-x-server-idle']"
  ) as HTMLElement | null;
}

/**
 * Read the on/off state of a shared Toggle (Radix Switch), which exposes
 * `aria-checked` rather than a native checkbox `.checked` property.
 */
function isChecked(el: HTMLElement): boolean {
  return el.getAttribute("aria-checked") === "true";
}

/** Toggle a shared Toggle by clicking it. */
async function clickCheckbox(checkbox: HTMLElement) {
  await act(async () => {
    checkbox.click();
  });
}

/**
 * Switch the panel to a settings category by clicking its nav item. Needed since
 * X Server provisioning now lives in its own top-level category rather
 * than under General, so it only renders once that category is selected.
 */
function selectCategory(id: string) {
  act(() => {
    const btn = container.querySelector(`[data-testid='settings-nav-${id}']`) as HTMLElement | null;
    btn?.click();
  });
}

setupSettingsRegion();

describe("SettingsPanel — dirty state on revert to default", () => {
  beforeEach(() => {
    // Use fake timers so the panel's 300ms debounced save (SAVE_DEBOUNCE_MS)
    // never fires on its own during a test. With real timers, a starved parallel
    // worker can let the debounce elapse between the two clicks of a
    // toggle-then-revert flow: the save would rewrite `savedSettings` to the
    // intermediate value, shifting the dirty baseline, so the revert click would
    // wrongly leave the tab dirty. Fake timers make the flow order-independent —
    // the debounce only advances when a test explicitly asks it to.
    vi.useFakeTimers();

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
      if (cmd === "save_settings") return Promise.resolve(undefined);
      if (cmd === "list_available_shells") return Promise.resolve([]);
      if (cmd === "get_default_shell") return Promise.resolve(null);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("clears dirty flag when setting is reverted to its last-saved value", async () => {
    seedSettings(FULL_SETTINGS);
    render();

    const checkbox = findShellIntegrationCheckbox();
    expect(checkbox).not.toBeNull();
    expect(isChecked(checkbox!)).toBe(true);

    // User disables shell integration → dirty
    await clickCheckbox(checkbox!);
    expect(isChecked(checkbox!)).toBe(false);
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);

    // User reverts to original (enabled) value → clean
    await clickCheckbox(checkbox!);
    expect(isChecked(checkbox!)).toBe(true);
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(false);
  });

  it("clears dirty flag after revert when settings were updated externally after mount", async () => {
    // Simulate panel mounting before loadFromBackend completes (sparse initial state)
    seedSettings(SPARSE_SETTINGS);
    render();

    // Simulate loadFromBackend: settings now include defaultShellIntegration
    await act(async () => {
      seedSettings(FULL_SETTINGS);
    });

    const checkbox = findShellIntegrationCheckbox();
    expect(checkbox).not.toBeNull();
    // Displayed value is true (from FULL_SETTINGS)
    expect(isChecked(checkbox!)).toBe(true);

    // User disables shell integration → dirty
    await clickCheckbox(checkbox!);
    expect(isChecked(checkbox!)).toBe(false);
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);

    // User reverts → because lastSavedSettingsRef was synced when the external update arrived,
    // the comparison correctly finds no difference → clean
    await clickCheckbox(checkbox!);
    expect(isChecked(checkbox!)).toBe(true);
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(false);
  });

  it("does not reset dirty baseline while user has pending unsaved changes", async () => {
    seedSettings(FULL_SETTINGS);
    render();

    const checkbox = findShellIntegrationCheckbox();
    expect(checkbox).not.toBeNull();

    // User disables shell integration → dirty
    await clickCheckbox(checkbox!);
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);

    // External settings update (e.g., skipUpdate) while user has unsaved edits
    await act(async () => {
      seedSettings({ ...FULL_SETTINGS, defaultX11Forwarding: false });
    });

    // Dirty flag must still be true — the external update must not have reset the baseline
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);
  });

  it("marks settings dirty when toggling Provide X server automatically", async () => {
    seedSettings(FULL_SETTINGS);
    render();
    selectCategory("x-server");

    const checkbox = findProvideXServerCheckbox();
    expect(checkbox).not.toBeNull();
    expect(isChecked(checkbox!)).toBe(true);

    // User disables auto-provisioning → dirty
    await clickCheckbox(checkbox!);
    expect(isChecked(checkbox!)).toBe(false);
    expect(currentSettingsView().provideXServerAutomatically).toBe(false);
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);

    // User reverts to original (enabled) value → clean
    await clickCheckbox(checkbox!);
    expect(isChecked(checkbox!)).toBe(true);
    expect(currentSettingsView().provideXServerAutomatically).toBe(true);
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(false);
  });

  it("reflects consent persisted on connect in the Provide X Server toggle (#1296)", async () => {
    // After a connect-time Enable, the backend persists
    // provide_x_server_automatically = Some(true); the Settings toggle must show
    // that as checked so the decision is visible and reversible in one place.
    seedSettings({ ...FULL_SETTINGS, provideXServerAutomatically: true });
    render();
    selectCategory("x-server");
    expect(isChecked(findProvideXServerCheckbox()!)).toBe(true);

    // A persisted decline (Some(false)) shows as unchecked.
    act(() => root.unmount());
    root = createRoot(container);
    seedSettings({ ...FULL_SETTINGS, provideXServerAutomatically: false });
    render();
    selectCategory("x-server");
    expect(isChecked(findProvideXServerCheckbox()!)).toBe(false);
  });

  it("marks settings dirty when toggling Stop X server when idle", async () => {
    seedSettings(FULL_SETTINGS);
    render();
    selectCategory("x-server");

    const checkbox = findStopXServerIdleCheckbox();
    expect(checkbox).not.toBeNull();
    expect(isChecked(checkbox!)).toBe(true);

    // User disables idle shutdown → dirty
    await clickCheckbox(checkbox!);
    expect(isChecked(checkbox!)).toBe(false);
    expect(currentSettingsView().stopXServerWhenIdle).toBe(false);
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);

    // User reverts to original (enabled) value → clean
    await clickCheckbox(checkbox!);
    expect(isChecked(checkbox!)).toBe(true);
    expect(currentSettingsView().stopXServerWhenIdle).toBe(true);
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(false);
  });
  // #5042: the shell hook is opt-in, so a settings file that never stored the
  // app-level default shows it off — and the label names what it really is.
  it("shows the shell-hook default off when the setting was never saved", async () => {
    seedSettings(SPARSE_SETTINGS);
    render();
    await act(async () => {});

    const checkbox = findShellIntegrationCheckbox();
    expect(checkbox).not.toBeNull();
    expect(isChecked(checkbox!)).toBe(false);
    expect(container.textContent).toContain("Add shell hook to new sessions automatically");
    expect(container.textContent).not.toContain("Shell integration by Default");
  });

  // #6476: the Plugins view's "Browse plugins…" lands on the plugin index.
  it("opens a deep-linked section: Plugins ▸ Browse plugins", async () => {
    seedSettings(SPARSE_SETTINGS);
    // The Plugins page lists trusted publishers and other lists on mount.
    const base = mockedInvoke.getMockImplementation()!;
    mockedInvoke.mockImplementation((cmd, ...rest) =>
      cmd.startsWith("list_") ? Promise.resolve([]) : base(cmd, ...rest)
    );
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      useAppStore.setState({
        pendingSettingsCategory: "plugins",
        pendingSettingsSection: "plugin-browse",
      });
      render();
      await act(async () => {});

      const browse = container.querySelector("[data-testid='settings-plugin-catalog']");
      expect(browse).not.toBeNull();
      expect(scrolled).toContain(browse);
      // Consumed once, so the next plain open does not scroll again.
      expect(useAppStore.getState().pendingSettingsSection).toBeNull();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  // #9848: "Browse plugins…" loads the index on arrival; a plain deep link does not.
  it.each([
    [true, 1],
    [false, 0],
  ] as const)(
    "with a Browse plugins request %s, fetches the plugin index %i time(s)",
    async (browsePlugins, fetches) => {
      seedSettings(SPARSE_SETTINGS);
      const base = mockedInvoke.getMockImplementation()!;
      mockedInvoke.mockImplementation((cmd, ...rest) => {
        if (cmd === "fetch_plugin_index") {
          return Promise.resolve({
            url: "https://e.com/index.json",
            isDefault: true,
            signature: "verified",
            entries: [],
          });
        }
        return cmd.startsWith("list_") ? Promise.resolve([]) : base(cmd, ...rest);
      });
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = () => {};
      try {
        useAppStore.setState({
          pendingSettingsCategory: "plugins",
          pendingSettingsSection: "plugin-browse",
          pendingSettingsBrowsePlugins: browsePlugins,
        });
        render();
        await act(async () => {});
        await act(async () => {});
        const calls = () => mockedInvoke.mock.calls.filter(([c]) => c === "fetch_plugin_index");
        expect(calls()).toHaveLength(fetches);
        expect(useAppStore.getState().pendingSettingsBrowsePlugins).toBe(false);

        // Leaving the page and coming back is not a new request.
        act(() => useAppStore.setState({ pendingSettingsCategory: "general" }));
        await act(async () => {});
        act(() => useAppStore.setState({ pendingSettingsCategory: "plugins" }));
        await act(async () => {});
        expect(calls()).toHaveLength(fetches);
      } finally {
        Element.prototype.scrollIntoView = original;
      }
    }
  );

  // #9026: with Reduce motion on, the deep link jumps instead of animating.
  it.each([
    ["on", "auto"],
    ["off", "smooth"],
  ] as const)(
    "scrolls a deep-linked section with Reduce motion %s using behavior %s",
    async (choice, behavior) => {
      seedSettings(SPARSE_SETTINGS);
      const base = mockedInvoke.getMockImplementation()!;
      mockedInvoke.mockImplementation((cmd, ...rest) =>
        cmd.startsWith("list_") ? Promise.resolve([]) : base(cmd, ...rest)
      );
      const calls: { el: Element; opts: unknown }[] = [];
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (this: Element, opts?: unknown) {
        calls.push({ el: this, opts });
      };
      document.documentElement.setAttribute(REDUCE_MOTION_ATTRIBUTE, choice);
      try {
        useAppStore.setState({
          pendingSettingsCategory: "plugins",
          pendingSettingsSection: "plugin-browse",
        });
        render();
        await act(async () => {});

        const browse = container.querySelector("[data-testid='settings-plugin-catalog']");
        const call = calls.find((c) => c.el === browse);
        expect(call?.opts).toEqual({ block: "start", behavior });
      } finally {
        Element.prototype.scrollIntoView = original;
        document.documentElement.removeAttribute(REDUCE_MOTION_ATTRIBUTE);
      }
    }
  );

  // #6675: the command palette's "Search settings for …" fills the search box.
  it("fills the search box from a pending search, once", async () => {
    seedSettings(SPARSE_SETTINGS);
    useAppStore.setState({ pendingSettingsSearch: "scrollback" });
    render();
    await act(async () => {});

    const search = container.querySelector<HTMLInputElement>(
      "[data-testid='settings-search-bar'] input"
    );
    expect(search?.value).toBe("scrollback");
    expect(useAppStore.getState().pendingSettingsSearch).toBeNull();
  });

  // #8988: the restored-shortcuts notice's "Show in Keyboard" opens the
  // Keyboard page with "Changed only" on, listing just the restored shortcuts.
  it("opens Keyboard with Changed only on from a changed-shortcuts link", async () => {
    seedSettings(SPARSE_SETTINGS);
    setKeybindingOverrides([{ action: "toggle-sidebar", key: "Ctrl+Shift+Y" }]);
    try {
      useAppStore.getState().openSettingsTab({ category: "keyboard", changedShortcuts: true });
      render();
      await act(async () => {});

      const chip = container.querySelector("[data-testid='keyboard-settings-changed-only']");
      expect(chip?.getAttribute("aria-pressed")).toBe("true");
      const rows = Array.from(container.querySelectorAll("[data-testid^='keybinding-row-']")).map(
        (row) => row.getAttribute("data-testid")
      );
      expect(rows).toEqual(["keybinding-row-toggle-sidebar"]);
      expect(useAppStore.getState().pendingSettingsChangedShortcuts).toBe(false);
    } finally {
      clearKeybindingOverrides();
    }
  });

  // #6581: the Connections sidebar's import link lands on, and focuses, the
  // "From another tool" group of Import & migration.
  it("scrolls to and focuses a deep-linked Import & migration group", async () => {
    seedSettings(SPARSE_SETTINGS);
    const base = mockedInvoke.getMockImplementation()!;
    mockedInvoke.mockImplementation((cmd, ...rest) =>
      cmd === "discover_mobaxterm_configs" || cmd === "import_ssh_config_connections"
        ? Promise.resolve([])
        : base(cmd, ...rest)
    );
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      useAppStore.setState({
        pendingSettingsCategory: "import",
        pendingSettingsSection: IMPORT_FROM_TOOL_ANCHOR,
      });
      render();
      await act(async () => {});

      const group = container.querySelector("[data-testid='import-migration-from-tool']");
      expect(group).not.toBeNull();
      expect(scrolled).toContain(group);
      expect(document.activeElement).toBe(group);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  // #6757: a local shell whose default shell cannot start opens Settings on
  // General ▸ Default shell, with its picker focused.
  it("scrolls to and focuses the deep-linked default shell picker", async () => {
    seedSettings(SPARSE_SETTINGS);
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      useAppStore.setState({
        pendingSettingsCategory: "general",
        pendingSettingsSection: DEFAULT_SHELL_ANCHOR,
      });
      render();
      await act(async () => {});

      const field = container.querySelector(`[data-settings-anchor='${DEFAULT_SHELL_ANCHOR}']`);
      expect(field).not.toBeNull();
      expect(scrolled).toContain(field);
      expect(document.activeElement).toBe(
        container.querySelector("[data-testid='settings-default-shell']")
      );
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});
