/**
 * `updateSettingsWith` (#7034): a field edit is applied to the freshest
 * settings document, after every save already in flight, so it neither puts
 * back nor is put back by that save.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { fakeBackend } from "@/test/fakeBackend";
import { installSettingsHarness, settingsDoc } from "@/test/settingsRegionTestHarness";
import type { AppSettings } from "@/types/connection";
import { useAppStore } from "./appStore";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

let teardown: () => void;

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  // No reflected dispatches and no subscription: the region's own diff of a
  // save has not reached this window yet, the window the lost update hit.
  teardown = installSettingsHarness(settingsDoc()).teardown;
});

afterEach(() => {
  teardown();
});

/** A `save_settings` whose reply the test releases. */
function deferredSaves() {
  const saved: AppSettings[] = [];
  const release: Array<() => void> = [];
  fakeBackend({
    save_settings: ({ settings }) => {
      saved.push(settings as AppSettings);
      return new Promise<void>((resolve) => release.push(resolve));
    },
  });
  return { saved, release };
}

describe("updateSettingsWith (#7034)", () => {
  it("waits for a save in flight and builds on the document it wrote", async () => {
    const { saved, release } = deferredSaves();
    const store = useAppStore.getState();

    const first = store.updateSettings(settingsDoc({ experimentalFeaturesEnabled: true }));
    const second = store.updateSettingsWith((latest) => ({
      ...latest,
      workflowLocalProcessEnabled: true,
    }));
    await Promise.resolve();
    // The second save waits: it has not been sent next to the first.
    expect(saved).toHaveLength(1);

    release[0]();
    await first;
    await vi.waitFor(() => expect(saved).toHaveLength(2));
    release[1]();
    await second;

    expect(saved[1].experimentalFeaturesEnabled).toBe(true);
    expect(saved[1].workflowLocalProcessEnabled).toBe(true);
  });

  it("saves at once when nothing is in flight", async () => {
    const { saved, release } = deferredSaves();

    const done = useAppStore
      .getState()
      .updateSettingsWith((latest) => ({ ...latest, workflowLocalProcessEnabled: true }));
    expect(saved).toHaveLength(1);
    expect(saved[0].workflowLocalProcessEnabled).toBe(true);
    release[0]();
    await done;
  });
});
