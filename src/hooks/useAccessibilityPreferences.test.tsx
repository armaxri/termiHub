/**
 * #6550: Settings ▸ Accessibility choices that act on the whole window — the
 * Reduce motion override on <html> and the persisted interface zoom shared with
 * the zoom shortcuts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const saveSettings = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/services/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/storage")>()),
  saveSettings,
}));

import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { REDUCE_MOTION_ATTRIBUTE } from "@/utils/reduceMotion";
import { useAccessibilityPreferences, ZOOM_PERSIST_DELAY_MS } from "./useAccessibilityPreferences";

function Harness() {
  useAccessibilityPreferences(useProjectedSettings());
  return null;
}

setupSettingsRegion();

let container: HTMLDivElement;
let root: Root;

function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Harness />));
}

const lastSaved = () => {
  const calls = saveSettings.mock.calls as unknown as Array<[{ interfaceZoom?: number }]>;
  return calls[calls.length - 1]?.[0];
};

describe("useAccessibilityPreferences (#6550)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    saveSettings.mockClear();
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.documentElement.removeAttribute(REDUCE_MOTION_ATTRIBUTE);
    vi.useRealTimers();
  });

  it("puts an explicit reduce-motion choice on <html> and removes it for system", () => {
    seedSettings({ reduceMotion: "on" });
    mount();
    expect(document.documentElement.getAttribute(REDUCE_MOTION_ATTRIBUTE)).toBe("on");

    act(() => seedSettings({ reduceMotion: "system" }));
    expect(document.documentElement.hasAttribute(REDUCE_MOTION_ATTRIBUTE)).toBe(false);
  });

  it("restores the saved interface zoom and follows edits to it", () => {
    seedSettings({ interfaceZoom: 1.5 });
    mount();
    expect(useAppStore.getState().zoomLevel).toBe(1.5);

    act(() => seedSettings({ interfaceZoom: undefined }));
    expect(useAppStore.getState().zoomLevel).toBe(1);
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("saves the level the zoom shortcuts set, once the presses settle", async () => {
    seedSettings({ fontSize: 14 });
    mount();

    act(() => {
      useAppStore.getState().zoomIn();
      useAppStore.getState().zoomIn();
    });
    expect(saveSettings).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ZOOM_PERSIST_DELAY_MS);
    });
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(lastSaved()).toMatchObject({ interfaceZoom: 1.21, fontSize: 14 });
    expect(useAppStore.getState().zoomLevel).toBe(1.21);
  });

  it("stores nothing for 100 % after a zoom reset", async () => {
    seedSettings({ interfaceZoom: 1.5 });
    mount();
    act(() => useAppStore.getState().zoomReset());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ZOOM_PERSIST_DELAY_MS);
    });
    expect(lastSaved()?.interfaceZoom).toBeUndefined();
    expect(useAppStore.getState().zoomLevel).toBe(1);
  });

  it("does not save before the settings document has loaded", async () => {
    mount();
    act(() => useAppStore.getState().zoomIn());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ZOOM_PERSIST_DELAY_MS);
    });
    expect(saveSettings).not.toHaveBeenCalled();
    expect(useAppStore.getState().zoomLevel).toBe(1.1);
  });
});
