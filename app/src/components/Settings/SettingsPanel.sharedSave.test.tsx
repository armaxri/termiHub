/**
 * One save path for Settings (#9431). The controls that used to write the
 * settings document themselves (Monitoring, Keyboard behaviour, the plugin
 * switches, Updates, Local programs, Serial) now save through the panel's
 * shared save: "Saved" shows beside the edited field (beside the section
 * heading for a list outside any field), and a failure shows
 * "Not saved" there, puts the value back and toasts the setting's name with a
 * Retry.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { currentSettingsView } from "@/store/settingsBridge";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { AppSettings } from "@/types/connection";
import { TooltipProvider, toast } from "@/components/ui";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { SettingsPanel } from "./SettingsPanel";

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

const STORED: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
  defaultShellIntegration: true,
  experimentalFeaturesEnabled: true,
  serialPortScanPrefixes: [{ prefix: "ttyUSB", enabled: true, builtIn: true }],
  updates: { autoCheck: true },
};

let container: HTMLDivElement;
let root: Root;
let saveFails: boolean;
let saves: AppSettings[];

async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

async function render() {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SettingsPanel tabId="dev9-settings-shared-save" isVisible={true} />
      </TooltipProvider>
    );
  });
  await settle();
}

/** Open `category` and return the control with `testId`. */
function controlOn(category: string, testId: string): HTMLElement {
  act(() => {
    container.querySelector<HTMLElement>(`[data-testid='settings-nav-${category}']`)?.click();
  });
  const el = container.querySelector<HTMLElement>(`[data-testid='${testId}']`);
  expect(el, `${testId} on ${category}`).not.toBeNull();
  return el!;
}

/** Click `el` as a pointer user and let the save finish. */
async function clickAndSave(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  });
  await act(async () => {
    el.click();
  });
  await settle();
}

function marks(testId: string): Element[] {
  return Array.from(container.querySelectorAll(`[data-testid='${testId}']`));
}

/** One switch per page that used to save past the panel. */
const SWITCHES: { page: string; category: string; testId: string; key: keyof AppSettings }[] = [
  {
    page: "Monitoring",
    category: "monitoring",
    testId: "toggle-monitor-local-shells",
    key: "monitorLocalShells",
  },
  {
    page: "Keyboard behaviour",
    category: "keyboard",
    testId: "keyboard-settings-passthrough",
    key: "terminalKeyPassthrough",
  },
  {
    page: "Plugin update check",
    category: "plugins",
    testId: "settings-plugin-update-check-enabled",
    key: "pluginUpdateCheckEnabled",
  },
  {
    page: "Frontend plugin gate",
    category: "plugins",
    testId: "settings-frontend-plugins-enabled",
    key: "frontendPluginsEnabled",
  },
  {
    page: "Local programs",
    category: "local-programs",
    testId: "workflow-local-process-toggle",
    key: "workflowLocalProcessEnabled",
  },
  { page: "Updates", category: "updates", testId: "update-auto-check", key: "updates" },
];

setupSettingsRegion();

describe("SettingsPanel — one save path (#9431)", () => {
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
    seedSettings(STORED);
    saveFails = false;
    saves = [];

    mockedInvoke.mockImplementation((cmd, args) => {
      if (cmd === "save_settings") {
        saves.push((args as { settings: AppSettings }).settings);
        return saveFails
          ? Promise.reject(new Error("settings file is read-only"))
          : Promise.resolve(undefined);
      }
      if (cmd === "get_app_info") return Promise.resolve({ version: "0.0.0", gitHash: "abc" });
      if (cmd === "list_available_shells") return Promise.resolve([]);
      if (cmd === "get_default_shell") return Promise.resolve(null);
      if (cmd === "list_trusted_publishers") return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it.each(SWITCHES)("$page shows 'Saved' beside its field", async ({ category, testId, key }) => {
    await render();
    const control = controlOn(category, testId);
    const before = JSON.stringify(currentSettingsView()[key]);
    await clickAndSave(control);

    expect(saves).toHaveLength(1);
    expect(JSON.stringify(saves[0][key])).not.toBe(before);
    const saved = marks("settings-saved-mark");
    expect(saved).toHaveLength(1);
    expect(control.closest("[data-settings-field]")!.contains(saved[0])).toBe(true);
  });

  it.each(SWITCHES)(
    "$page shows 'Not saved', puts the value back and names the setting with a Retry",
    async ({ category, testId, key }) => {
      saveFails = true;
      const failure = vi.spyOn(toast, "failure");
      await render();
      const control = controlOn(category, testId);
      const before = JSON.stringify(currentSettingsView()[key]);
      const label = control
        .closest("[data-settings-field]")!
        .querySelector(".settings-form__label")!
        .textContent!.trim();
      await clickAndSave(control);

      const notSaved = marks("settings-not-saved-mark");
      expect(notSaved).toHaveLength(1);
      expect(control.closest("[data-settings-field]")!.contains(notSaved[0])).toBe(true);
      expect(JSON.stringify(currentSettingsView()[key])).toBe(before);
      const shown = failure.mock.calls[failure.mock.calls.length - 1][0] as ToastFailure;
      expect(shown.title).toContain(label);
      expect(shown.retry).toBeTypeOf("function");
    }
  );

  it("Serial prefixes, outside any field, show 'Saved' beside their heading and name the setting on failure", async () => {
    await render();
    act(() => {
      container.querySelector<HTMLElement>("[data-testid='settings-nav-serial']")?.click();
    });
    const disclosure = container.querySelector<HTMLElement>(
      "[data-testid='settings-serial-prefixes-disclosure']"
    );
    if (disclosure) act(() => disclosure.click());
    const toggle = container.querySelector<HTMLElement>(
      "[aria-label='Toggle serial port prefix ttyUSB']"
    )!;
    await clickAndSave(toggle);
    expect(saves[0].serialPortScanPrefixes?.[0].enabled).toBe(false);
    // Beside the section heading, as a field shows it beside its label, not
    // in a pill over the page.
    const heading = container.querySelector(
      "[data-testid='settings-serial-port-prefixes'] [data-testid='settings-section-heading']"
    )!;
    expect(heading.querySelector("[data-testid='settings-saved-mark']")).not.toBeNull();
    expect(
      container.querySelector("[data-testid='settings-saved-ack']")?.getAttribute("data-anchored")
    ).toBe("field");

    saveFails = true;
    const failure = vi.spyOn(toast, "failure");
    await clickAndSave(
      container.querySelector<HTMLElement>("[aria-label='Toggle serial port prefix ttyUSB']")!
    );
    const shown = failure.mock.calls[failure.mock.calls.length - 1][0] as ToastFailure;
    expect(shown.title).toContain("Serial port scan prefixes");
    expect(shown.retry).toBeTypeOf("function");
  });
});
