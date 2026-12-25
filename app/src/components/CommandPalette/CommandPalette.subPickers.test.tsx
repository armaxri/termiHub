/**
 * Command palette tests (#1484), sub-pickers: Run automation on broadcast group and its
 * automation picker.
 *
 * The connect flow itself is covered by useConnectSavedConnection's own tests;
 * here it is mocked so the palette's wiring is verified in isolation.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { act } from "react";
import { useAppStore } from "@/store/appStore";
import { installBroadcastHarness } from "@/test/broadcastHarness";
import { ensureBroadcastSubscribed } from "@/store/broadcastBridge";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import type { Automation } from "@/types/generated/Automation";
import {
  activeLabel,
  automation,
  getInput,
  keydown,
  remount,
  setStore,
  setupCommandPalette,
  typeInto,
} from "@/test/commandPaletteHarness";

vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: vi.fn(() => Promise.resolve()) }),
}));

setupCommandPalette();

describe("CommandPalette", () => {
  describe("Run automation on broadcast group (#3430)", () => {
    let harness: ReturnType<typeof installBroadcastHarness> | null = null;

    /** Seed the broadcast region + connected targets, then remount the palette. */
    async function setup(opts: {
      active: boolean;
      connected: string[];
      automations?: Automation[];
    }): Promise<ReturnType<typeof vi.fn>> {
      harness = installBroadcastHarness({
        active: opts.active,
        sourceTabId: opts.active ? "t1" : null,
        targetTabIds: opts.active ? ["t1", "t2", "t3"] : [],
      });
      await act(async () => {
        await ensureBroadcastSubscribed();
      });
      const runAutomation = vi.fn(() => Promise.resolve());
      setStore({
        runAutomation,
        getBroadcastTargetTabIds: () => [...opts.connected],
        ...automationLibraryState(
          opts.automations ?? [automation("wf-1", "Deploy"), automation("wf-2", "Health Check")]
        ),
      });
      await remount();
      return runAutomation;
    }

    function broadcastItem(): HTMLElement | null {
      return document.querySelector('[data-testid="command-palette-item-broadcast"]');
    }

    afterEach(() => {
      harness?.teardown();
      harness = null;
    });

    it("is hidden while broadcasting is off", async () => {
      await setup({ active: false, connected: [] });
      expect(broadcastItem()).toBeNull();
    });

    it("is listed and enabled while broadcasting with a connected terminal", async () => {
      await setup({ active: true, connected: ["t1", "t2"] });
      const item = broadcastItem();
      expect(item).not.toBeNull();
      expect(item?.getAttribute("aria-disabled")).toBeNull();
      expect(item?.textContent).toContain("Run automation on broadcast group");
      expect(item?.textContent).toContain("2 terminals");
    });

    it("is disabled and inert when the group has no connected terminals", async () => {
      const runAutomation = await setup({ active: true, connected: [] });
      typeInto("run automation on broadcast group");
      expect(activeLabel()).toContain("Run automation on broadcast group");
      expect(broadcastItem()?.getAttribute("aria-disabled")).toBe("true");
      keydown("Enter");
      // Still on the root list, palette open, nothing run.
      expect(document.querySelector('[data-testid="command-palette-picker"]')).toBeNull();
      expect(useAppStore.getState().commandPaletteOpen).toBe(true);
      expect(runAutomation).not.toHaveBeenCalled();
    });

    it("is disabled when there are no automations to run", async () => {
      await setup({ active: true, connected: ["t1"], automations: [] });
      // The empty list leaves it out (#8535); a search finds it with its reason.
      expect(broadcastItem()).toBeNull();
      typeInto("broadcast");
      expect(broadcastItem()?.getAttribute("aria-disabled")).toBe("true");
    });

    it("opens a automation picker listing every automation", async () => {
      await setup({ active: true, connected: ["t1", "t2"] });
      typeInto("run automation on broadcast group");
      keydown("Enter");
      expect(useAppStore.getState().commandPaletteOpen).toBe(true);
      expect(document.querySelector('[data-testid="command-palette-picker"]')).not.toBeNull();
      expect(getInput().value).toBe("");
      const labels = [...document.querySelectorAll(".command-palette__label")].map(
        (el) => el.textContent
      );
      expect(labels).toEqual(["Run Deploy", "Run Health Check"]);
    });

    it("runs the picked automation on the group's connected terminals and closes", async () => {
      const runAutomation = await setup({ active: true, connected: ["t1", "t3"] });
      typeInto("run automation on broadcast group");
      keydown("Enter");
      typeInto("health");
      expect(activeLabel()).toBe("Run Health Check");
      keydown("Enter");
      expect(runAutomation).toHaveBeenCalledWith("wf-2", {
        targetTabIds: ["t1", "t3"],
        origin: "palette",
      });
      expect(useAppStore.getState().commandPaletteOpen).toBe(false);
    });

    it("Backspace on an empty picker query returns to the command list", async () => {
      const runAutomation = await setup({ active: true, connected: ["t1"] });
      typeInto("run automation on broadcast group");
      keydown("Enter");
      expect(document.querySelector('[data-testid="command-palette-picker"]')).not.toBeNull();
      keydown("Backspace");
      expect(document.querySelector('[data-testid="command-palette-picker"]')).toBeNull();
      expect(broadcastItem()).not.toBeNull();
      expect(runAutomation).not.toHaveBeenCalled();
    });
  });
});
