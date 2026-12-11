/**
 * A settings save reaches the region double through the fake `save_settings`,
 * the way it reaches the region through the backend in the app (#7337).
 */
import { describe, it, expect, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { fakeBackend } from "@/test/fakeBackend";
import {
  seedSettings,
  settingsDoc,
  settingsHarnessTransport,
  setupSettingsRegion,
} from "@/test/settingsRegionTestHarness";
import { currentSettingsView } from "@/store/settingsBridge";
import { useAppStore } from "@/store/appStore";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

setupSettingsRegion();

describe("the fake save_settings folds the settings region (#7337)", () => {
  it("shows a saved document in the view without any client intent", async () => {
    fakeBackend({ save_settings: () => undefined });
    seedSettings({ fontSize: 12 });

    await useAppStore.getState().updateSettings(settingsDoc({ fontSize: 16 }));

    expect(currentSettingsView().fontSize).toBe(16);
    expect(settingsHarnessTransport().regionView().fontSize).toBe(16);
    expect(settingsHarnessTransport().kinds()).toEqual([]);
  });

  it("folds with a mock that has no implementation at all", async () => {
    vi.mocked(invoke).mockReset();
    await useAppStore.getState().updateSettings(settingsDoc({ fontSize: 18 }));
    expect(currentSettingsView().fontSize).toBe(18);
  });

  it("the region is the saved document: a field the save removed is gone", async () => {
    fakeBackend({ save_settings: () => undefined });
    seedSettings({ fontSize: 12, defaultUser: "ada" });

    await useAppStore.getState().updateSettings(settingsDoc({ fontSize: 12 }));

    expect(currentSettingsView()).not.toHaveProperty("defaultUser");
  });

  it("a rejected save folds nothing", async () => {
    fakeBackend({
      save_settings: () => {
        throw new Error("disk full");
      },
    });
    seedSettings({ fontSize: 12 });

    await useAppStore.getState().updateSettings(settingsDoc({ fontSize: 16 }));

    expect(currentSettingsView().fontSize).toBe(12);
  });

  it("leaves every other command's result untouched", async () => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockReturnValue("raw" as never);
    expect(invoke("get_settings")).toBe("raw");
  });
});
