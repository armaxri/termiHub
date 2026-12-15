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

  it("builds an idle edit on the save that just finished, not on the older view (#7320)", async () => {
    // Two awaited edits back to back. The first save is done, but its region
    // diff has not reached this window: the view is still the old document.
    const { saved, release } = deferredSaves();
    const store = useAppStore.getState();

    const first = store.updateSettingsWith((latest) => ({
      ...latest,
      experimentalFeaturesEnabled: true,
    }));
    release[0]();
    await first;

    const second = store.updateSettingsWith((latest) => ({
      ...latest,
      workflowLocalProcessEnabled: true,
    }));
    // Idle: sent at once…
    expect(saved).toHaveLength(2);
    release[1]();
    await second;
    // …and it holds the first edit too, instead of saving it away.
    expect(saved[1].experimentalFeaturesEnabled).toBe(true);
    expect(saved[1].workflowLocalProcessEnabled).toBe(true);
  });

  it("sends nothing to the region after a save (#7337)", async () => {
    // `save_settings` folds the persisted document into the region on the
    // backend. A copy sent from here was a second writer of the region, built
    // from this window's view: as a whole document it took a field the backend
    // had just written and folded (the X server consent) back out (#7320).
    teardown();
    const harness = installSettingsHarness(settingsDoc());
    teardown = harness.teardown;
    const { release } = deferredSaves();
    const store = useAppStore.getState();

    // A changed field, then a removed one (which used to send the document).
    const changed = store.updateSettingsWith((latest) => ({
      ...latest,
      workflowLocalProcessEnabled: true,
    }));
    release[0]();
    await changed;
    const removed = store.updateSettingsWith((latest) => {
      const { workflowLocalProcessEnabled: _dropped, ...rest } = latest;
      return rest;
    });
    release[1]();
    await removed;

    expect(harness.transport.dispatched).toEqual([]);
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
