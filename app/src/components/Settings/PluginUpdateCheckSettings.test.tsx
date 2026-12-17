/**
 * PluginUpdateCheckSettings: the default-off periodic plugin update
 * check. Pins that the section explains the install-only / confirm-always model,
 * the toggle defaults off, and flipping it persists the merged settings.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AppSettings } from "@/types/connection";

let mockSettings: AppSettings;
const updateSettings = vi.fn((_settings: AppSettings) => Promise.resolve());

vi.mock("@/store/useProjectedSettings", () => ({
  useProjectedSettings: (): AppSettings => mockSettings,
}));

interface FakeStoreState {
  updateSettings: (settings: AppSettings) => Promise<void>;
  updateSettingsWith: (update: (latest: AppSettings) => AppSettings) => Promise<void>;
}

// The writer resolves against the latest saved settings (#7038); here that is the
// projected snapshot, so the merged document still reaches `updateSettings`.
const updateSettingsWith = (update: (latest: AppSettings) => AppSettings) =>
  updateSettings(update(mockSettings));

vi.mock("@/store/appStore", () => ({
  useAppStore: <T,>(selector: (s: FakeStoreState) => T): T =>
    selector({ updateSettings, updateSettingsWith }),
}));

import { PluginUpdateCheckSettings } from "./PluginUpdateCheckSettings";

let container: HTMLDivElement;
let root: Root;

const baseSettings: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function render() {
  act(() => {
    root.render(<PluginUpdateCheckSettings />);
  });
}

describe("PluginUpdateCheckSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockSettings = { ...baseSettings };
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders the section explaining updates are never installed automatically", () => {
    render();
    expect(query("settings-plugin-update-check")).not.toBeNull();
    expect(container.textContent).toContain("never installed automatically");
  });

  it("defaults the toggle off when the setting is unset", () => {
    render();
    expect(query("settings-plugin-update-check-enabled")!.getAttribute("aria-checked")).toBe(
      "false"
    );
  });

  it("persists the merged settings with the flag on when enabled", () => {
    render();
    act(() => query("settings-plugin-update-check-enabled")!.click());
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ ...baseSettings, pluginUpdateCheckEnabled: true })
    );
  });

  it("persists the flag off when disabled", () => {
    mockSettings = { ...baseSettings, pluginUpdateCheckEnabled: true };
    render();
    expect(query("settings-plugin-update-check-enabled")!.getAttribute("aria-checked")).toBe(
      "true"
    );
    act(() => query("settings-plugin-update-check-enabled")!.click());
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ pluginUpdateCheckEnabled: false })
    );
  });

  it("shows Default while the check follows its default (#7897)", () => {
    render();
    expect(query("settings-plugin-update-check-enabled-default")?.textContent).toBe("Default");
    expect(query("settings-plugin-update-check-enabled-reset")).toBeNull();
  });

  it("offers Reset once turned on, and Reset unsets it (#7897)", () => {
    mockSettings = { ...baseSettings, pluginUpdateCheckEnabled: true };
    render();
    expect(query("settings-plugin-update-check-enabled-default")).toBeNull();
    act(() => query("settings-plugin-update-check-enabled-reset")!.click());
    const saved = updateSettings.mock.calls[updateSettings.mock.calls.length - 1][0];
    expect(saved.pluginUpdateCheckEnabled).toBeUndefined();
  });
});
