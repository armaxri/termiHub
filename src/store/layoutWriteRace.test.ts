/**
 * A waiting layout write (#7143): window B changes its layout, and before B's
 * 300 ms write fires, window A saves a newer settings document (another setting,
 * or "Reset all settings"). A's save has not reached B's settings view yet. B's
 * write sets only `layout` on the document the backend saved last, so it does
 * not put back what A saved.
 *
 * This store is window B. Window A is a save straight to the backend, which B's
 * view does not see.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { fakeBackend } from "@/test/fakeBackend";
import { installSettingsHarness, settingsDoc } from "@/test/settingsRegionTestHarness";
import { __emitSettingsViewForTest, currentSettingsView } from "@/store/settingsBridge";
import { DEFAULT_LAYOUT, LAYOUT_PRESETS, type AppSettings } from "@/types/connection";
import { cancelDebouncedWrites } from "@/utils/debouncedWrites";
import { useAppStore } from "./appStore";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

/** What both windows saw before A's save: custom preferences. */
const BEFORE = settingsDoc({ theme: "light", experimentalFeaturesEnabled: false });

let teardown: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  useAppStore.setState(useAppStore.getInitialState());
  teardown = installSettingsHarness(BEFORE).teardown;
  // Window B's view: the document before A's save.
  __emitSettingsViewForTest(BEFORE, 1);
});

afterEach(() => {
  cancelDebouncedWrites();
  teardown();
  vi.useRealTimers();
});

/** The backend's settings file, shared by both windows. */
function sharedBackend(initial: AppSettings) {
  const disk = { doc: structuredClone(initial) };
  const saved: AppSettings[] = [];
  fakeBackend({
    get_settings: () => structuredClone(disk.doc),
    save_settings: ({ settings }) => {
      saved.push(settings as AppSettings);
      disk.doc = structuredClone(settings as AppSettings);
    },
  });
  return { disk, saved };
}

describe("a waiting layout write does not undo another window's save (#7143)", () => {
  it("keeps a setting window A changed while B's layout write waited", async () => {
    const backend = sharedBackend(BEFORE);

    useAppStore.getState().applyLayoutPreset("zen");
    // Window A saves another setting; B's view does not have it yet.
    backend.disk.doc = { ...BEFORE, experimentalFeaturesEnabled: true };
    expect(currentSettingsView().experimentalFeaturesEnabled).toBe(false);

    await vi.advanceTimersByTimeAsync(300);

    expect(backend.saved).toHaveLength(1);
    expect(backend.disk.doc.experimentalFeaturesEnabled).toBe(true);
    expect(backend.disk.doc.theme).toBe("light");
    expect(backend.disk.doc.layout).toEqual(LAYOUT_PRESETS.zen);
  });

  it("does not bring old preferences back after window A reset all settings", async () => {
    const backend = sharedBackend(BEFORE);

    useAppStore.getState().updateLayoutConfig({ statusBarVisible: false });
    // Window A resets all settings: the document without the custom values.
    const reset = settingsDoc();
    backend.disk.doc = reset;
    expect(currentSettingsView().theme).toBe("light");

    await vi.advanceTimersByTimeAsync(300);

    expect(backend.saved).toHaveLength(1);
    expect(backend.disk.doc).toEqual({
      ...reset,
      layout: { ...DEFAULT_LAYOUT, statusBarVisible: false },
    });
  });

  it("waits for this window's own save in flight and keeps it", async () => {
    const backend = sharedBackend(BEFORE);
    let release: () => void = () => {};
    fakeBackend({
      get_settings: () => structuredClone(backend.disk.doc),
      save_settings: ({ settings }) => {
        backend.saved.push(settings as AppSettings);
        // The save lands on disk only when the test releases it.
        return new Promise<void>((resolve) => {
          release = () => {
            backend.disk.doc = structuredClone(settings as AppSettings);
            resolve();
          };
        });
      },
    });

    useAppStore.getState().applyLayoutPreset("focus");
    const ownSave = useAppStore
      .getState()
      .updateSettingsWith((latest) => ({ ...latest, theme: "dark" }));
    await vi.advanceTimersByTimeAsync(300);
    // The layout write waits for the theme save instead of racing it.
    expect(backend.saved).toHaveLength(1);

    release();
    await ownSave;
    await vi.waitFor(() => expect(backend.saved).toHaveLength(2));
    release();
    await vi.waitFor(() => expect(backend.disk.doc.layout).toEqual(LAYOUT_PRESETS.focus));

    expect(backend.disk.doc.theme).toBe("dark");
  });

  it("falls back to this window's document when the saved one cannot be read", async () => {
    const saved: AppSettings[] = [];
    fakeBackend({
      get_settings: () => {
        throw new Error("backend gone");
      },
      save_settings: ({ settings }) => {
        saved.push(settings as AppSettings);
      },
    });

    const view = { ...BEFORE, experimentalFeaturesEnabled: true };
    __emitSettingsViewForTest(view, 2);

    useAppStore.getState().applyLayoutPreset("zen");
    await vi.advanceTimersByTimeAsync(300);

    expect(saved).toEqual([{ ...view, layout: LAYOUT_PRESETS.zen }]);
  });
});
