/**
 * FrontendPluginGateSettings (#2048): the default-off opt-in that gates untrusted
 * frontend-plugin JavaScript. These tests pin that the section + trust warning
 * render, the toggle reflects the projected setting (defaulting off), and flipping
 * it persists the merged settings via `updateSettings`. Part of
 * #2934.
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

import { FRONTEND_PLUGIN_ACCESS } from "@/components/Plugins/pluginPresentation";
import { FrontendPluginGateSettings } from "./FrontendPluginGateSettings";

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
    root.render(<FrontendPluginGateSettings />);
  });
}

describe("FrontendPluginGateSettings", () => {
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

  it("renders the experimental section, trust warning, and toggle", () => {
    render();
    expect(query("settings-frontend-plugin-gate")).not.toBeNull();
    expect(query("settings-frontend-plugins-enabled")).not.toBeNull();
    expect(container.textContent).toContain("Frontend plugins (experimental)");
    expect(container.textContent).toContain("untrusted JavaScript");
  });

  it("states the same access as the plugin install dialog (#6923)", () => {
    render();
    expect(container.textContent).toContain(
      "Frontend plugins run untrusted JavaScript inside termiHub with full access to the app and your connections, and only weak isolation."
    );
    expect(FRONTEND_PLUGIN_ACCESS).toBe(
      "full access to the app and your connections, and only weak isolation"
    );
  });

  it("keeps the warning hint to one short line with the details behind the help tip (#5900)", () => {
    render();
    const hint = query("settings-frontend-plugins-enabled-hint")!.textContent ?? "";
    expect(hint).toBe("Experimental. Runs JavaScript that plugins provide.");
    expect(query("settings-frontend-plugins-enabled-help")).not.toBeNull();
  });

  it("defaults the toggle off when the setting is unset", () => {
    render();
    expect(query("settings-frontend-plugins-enabled")!.getAttribute("aria-checked")).toBe("false");
  });

  it("reflects an enabled setting", () => {
    mockSettings = { ...baseSettings, frontendPluginsEnabled: true };
    render();
    expect(query("settings-frontend-plugins-enabled")!.getAttribute("aria-checked")).toBe("true");
  });

  it("persists the merged settings with the flag on when enabled", () => {
    render();
    act(() => query("settings-frontend-plugins-enabled")!.click());
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ ...baseSettings, frontendPluginsEnabled: true })
    );
  });

  it("persists the flag off when disabled", () => {
    mockSettings = { ...baseSettings, frontendPluginsEnabled: true };
    render();
    act(() => query("settings-frontend-plugins-enabled")!.click());
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ frontendPluginsEnabled: false })
    );
  });

  it("marks the switch Default while it is off (#8402)", () => {
    render();
    expect(query("settings-frontend-plugins-enabled-default")).not.toBeNull();
    expect(query("settings-frontend-plugins-enabled-reset")).toBeNull();
  });

  it("offers Reset to default once it is on, and resets it to off (#8402)", () => {
    mockSettings = { ...baseSettings, frontendPluginsEnabled: true };
    render();
    expect(query("settings-frontend-plugins-enabled-default")).toBeNull();
    act(() => query("settings-frontend-plugins-enabled-reset")!.click());
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ frontendPluginsEnabled: false })
    );
  });
});
