/**
 * Regression test for #7034: the "Allow automations to run local programs"
 * switch lost its click when it was flipped right after experimental features
 * were turned on.
 *
 * Turning experimental features on is a debounced Settings-panel edit: the
 * region shows it at once, the save follows 300ms later. The panel used to save
 * the whole document it had built at edit time, so its late save put back the
 * switch's old value. These tests go through the real settings store, the real
 * `updateSettings` and the `settings` projection region.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { currentSettingsView } from "@/store/settingsBridge";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import type { AppSettings } from "@/types/connection";
import { TooltipProvider } from "@/components/ui";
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

const TAB_ID = "test-settings-tab";

let container: HTMLDivElement;
let root: Root;
/** Every document `save_settings` received, in order (what settings.json holds last). */
let saved: AppSettings[];

async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

async function render() {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SettingsPanel tabId={TAB_ID} isVisible={true} />
      </TooltipProvider>
    );
  });
  await settle();
}

async function click(testId: string) {
  const el = container.querySelector<HTMLElement>(`[data-testid='${testId}']`);
  expect(el, testId).not.toBeNull();
  await act(async () => {
    el!.click();
  });
}

setupSettingsRegion();

describe("SettingsPanel — local programs right after experimental features (#7034)", () => {
  beforeEach(() => {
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
    seedSettings({ experimentalFeaturesEnabled: false, workflowLocalProcessEnabled: false });

    saved = [];
    mockedInvoke.mockImplementation((cmd, args) => {
      if (cmd === "save_settings") {
        saved.push((args as { settings: AppSettings }).settings);
        return Promise.resolve(undefined);
      }
      if (cmd === "list_confirmed_local_commands") return Promise.resolve([]);
      if (cmd === "interpreters_among") return Promise.resolve([]);
      if (cmd === "list_available_shells") return Promise.resolve([]);
      if (cmd === "get_default_shell") return Promise.resolve(null);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("keeps the switch on when it is flipped before the experimental save runs", async () => {
    await render();

    await click("settings-experimental-features");
    expect(currentSettingsView().experimentalFeaturesEnabled).toBe(true);

    // Straight to the switch, inside the 300ms auto-save window.
    await click("settings-nav-local-programs");
    const toggle = container.querySelector("[data-testid='workflow-local-process-toggle']");
    expect(toggle?.hasAttribute("disabled")).toBe(false);
    await click("workflow-local-process-toggle");
    await settle();

    // The experimental auto-save now runs.
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    await settle();

    const view = currentSettingsView();
    expect(view.experimentalFeaturesEnabled).toBe(true);
    expect(view.workflowLocalProcessEnabled).toBe(true);
    const last = saved[saved.length - 1];
    expect(last.experimentalFeaturesEnabled).toBe(true);
    expect(last.workflowLocalProcessEnabled).toBe(true);
    expect(
      container
        .querySelector("[data-testid='workflow-local-process-toggle']")
        ?.getAttribute("aria-checked")
    ).toBe("true");
  });
});
