/**
 * Moving a whole tab group or a whole panel to another window (#8685): the
 * batch hand-off moves every tab, a partial failure keeps the moved tabs moved
 * and offers one Retry for the rest, and each move ends like a single-tab move
 * (#8682): the destination is focused and an emptied secondary window closes.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const openWindow = vi.fn();
const sendHandoffToWindow = vi.fn();
const focusWindow = vi.fn();

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  openWindow: (...args: unknown[]) => openWindow(...args),
  sendHandoffToWindow: (...args: unknown[]) => sendHandoffToWindow(...args),
  focusWindow: (...args: unknown[]) => focusWindow(...args),
  claimSession: vi.fn(() => Promise.resolve(null)),
  releaseSession: vi.fn(() => Promise.resolve(true)),
  takePendingHandoffs: vi.fn(() => Promise.resolve([])),
  listSessionOwners: vi.fn(() => Promise.resolve({})),
}));

import { getCurrentWindow } from "@tauri-apps/api/window";
import { toast } from "@/components/ui";
import type { TabHandoffRecord } from "@/types/window";
import { useAppStore } from "./appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";

const closeWindow = vi.fn();

/** Run this test's store as the window labelled `label`. */
function runAsWindow(label: string): void {
  vi.mocked(getCurrentWindow).mockReturnValue({
    label,
    close: closeWindow,
  } as unknown as ReturnType<typeof getCurrentWindow>);
}

/** Add `count` live terminal tabs to the shown group's active panel. */
function addTabs(count: number, prefix: string): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = useAppStore.getState().addTab(`${prefix} ${i}`, "local");
    useAppStore.getState().setTabSessionId(id, `sess-${prefix}-${i}`);
    ids.push(id);
  }
  return ids;
}

/** Every tab id of this window, across all groups. */
function windowTabIds(): string[] {
  const layout = layoutState();
  return layout.tabGroups.flatMap((g) =>
    getAllLeaves(g.id === layout.activeTabGroupId ? layout.rootPanel : g.rootPanel).flatMap((l) =>
      l.tabs.map((t) => t.id)
    )
  );
}

/** The titles of the tabs handed off, in order. */
function handedOffTitles(): string[] {
  return sendHandoffToWindow.mock.calls.map(([, record]) => (record as TabHandoffRecord).tab.title);
}

const toWin2 = { kind: "existing", label: "win-2" } as const;

describe("moving a tab group or a panel to another window (#8685)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    runAsWindow("main");
    openWindow.mockResolvedValue("win-9");
    sendHandoffToWindow.mockResolvedValue(undefined);
    focusWindow.mockResolvedValue(undefined);
    closeWindow.mockResolvedValue(undefined);
  });

  describe("group move", () => {
    it("moves every tab of the group, keeps the sessions alive and closes its chip", async () => {
      addTabs(2, "main");
      const groupId = useAppStore.getState().addTabGroup("Ops");
      const opsTabs = addTabs(3, "ops");

      await useAppStore.getState().moveTabGroupToWindow(groupId, toWin2);

      expect(handedOffTitles()).toEqual(["ops 0", "ops 1", "ops 2"]);
      // One batch: the destination can re-pair transfer views (#4751).
      const batchIds = sendHandoffToWindow.mock.calls.map(
        ([, r]) => (r as TabHandoffRecord).tab.moveBatchId
      );
      expect(new Set(batchIds).size).toBe(1);
      for (const id of opsTabs) expect(windowTabIds()).not.toContain(id);
      expect(layoutState().tabGroups.map((g) => g.name)).not.toContain("Ops");
      // The moved sessions are adopted by the destination, not torn down.
      expect(useAppStore.getState().movingSessionIds).toEqual(
        expect.arrayContaining(["sess-ops-0", "sess-ops-1", "sess-ops-2"])
      );
      expect(focusWindow).toHaveBeenCalledWith("win-2");
    });

    it("moves a group that is not the shown one", async () => {
      const mainTabs = addTabs(1, "main");
      const firstGroup = layoutState().activeTabGroupId;
      useAppStore.getState().addTabGroup("Ops");
      addTabs(1, "ops");

      await useAppStore.getState().moveTabGroupToWindow(firstGroup, toWin2);

      expect(handedOffTitles()).toEqual(["main 0"]);
      expect(windowTabIds()).not.toContain(mainTabs[0]);
      expect(layoutState().tabGroups).toHaveLength(1);
    });

    it("opens a new window with the first tab and queues the rest for it", async () => {
      const groupId = layoutState().activeTabGroupId;
      addTabs(3, "g");

      await useAppStore.getState().moveTabGroupToWindow(groupId, { kind: "new" });

      expect(openWindow).toHaveBeenCalledTimes(1);
      expect((openWindow.mock.calls[0][0] as TabHandoffRecord).tab.title).toBe("g 0");
      expect(sendHandoffToWindow.mock.calls.map(([label]) => label)).toEqual(["win-9", "win-9"]);
      expect(windowTabIds()).toHaveLength(0);
    });
  });

  describe("panel move", () => {
    it("moves every tab of the panel and leaves the other panel alone", async () => {
      const stay = addTabs(1, "stay");
      const leaf = getAllLeaves(layoutState().rootPanel)[0];
      // Split the first tab off into its own panel, then fill the source panel.
      const moving = addTabs(2, "move");
      useAppStore.getState().splitPanelWithTab(stay[0], leaf.id, leaf.id, "right");
      const movingPanel = getAllLeaves(layoutState().rootPanel).find((l) =>
        l.tabs.some((t) => t.id === moving[0])
      );
      expect(movingPanel).toBeDefined();

      await useAppStore.getState().movePanelToWindow(movingPanel!.id, toWin2);

      expect(handedOffTitles()).toEqual(["move 0", "move 1"]);
      expect(windowTabIds()).toEqual(stay);
      // The emptied panel is gone; one panel remains.
      expect(getAllLeaves(layoutState().rootPanel)).toHaveLength(1);
      expect(closeWindow).not.toHaveBeenCalled();
    });
  });

  describe("partial failure", () => {
    it("keeps the moved tabs moved and offers one Retry for the rest", async () => {
      const groupId = layoutState().activeTabGroupId;
      const ids = addTabs(3, "p");
      const err = new Error("the window “win-2” is closed or closing");
      sendHandoffToWindow
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(err)
        .mockResolvedValue(undefined);
      const failure = vi.spyOn(toast, "failure").mockReturnValue("t");

      await useAppStore.getState().moveTabGroupToWindow(groupId, toWin2);

      expect(windowTabIds()).toEqual([ids[1], ids[2]]);
      expect(failure).toHaveBeenCalledTimes(1);
      expect(failure).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Couldn't move 2 of 3 tabs to Window 2", reason: err })
      );
      // The sessions that stayed are no longer marked as moving.
      const moving = useAppStore.getState().movingSessionIds;
      expect(moving).toContain("sess-p-0");
      expect(moving).not.toContain("sess-p-1");
      expect(moving).not.toContain("sess-p-2");
      // The tabs that did move still end like a single move: destination focused.
      expect(focusWindow).toHaveBeenCalledWith("win-2");

      // Retry sends only the two that stayed.
      sendHandoffToWindow.mockClear();
      const { retry } = failure.mock.calls[0][0] as { retry: () => void };
      retry();
      await vi.waitFor(() => expect(windowTabIds()).toHaveLength(0));
      expect(handedOffTitles()).toEqual(["p 1", "p 2"]);
    });

    it("retries into the new window that opened, not another new one", async () => {
      const groupId = layoutState().activeTabGroupId;
      addTabs(2, "n");
      sendHandoffToWindow.mockRejectedValueOnce(new Error("closed"));
      const failure = vi.spyOn(toast, "failure").mockReturnValue("t");

      await useAppStore.getState().moveTabGroupToWindow(groupId, { kind: "new" });
      expect(failure.mock.calls[0][0].title).toBe("Couldn't move 1 of 2 tabs to a new window");

      openWindow.mockClear();
      (failure.mock.calls[0][0] as { retry: () => void }).retry();
      await vi.waitFor(() => expect(windowTabIds()).toHaveLength(0));
      expect(openWindow).not.toHaveBeenCalled();
      expect(sendHandoffToWindow).toHaveBeenLastCalledWith("win-9", expect.anything());
    });

    it("keeps every tab and focuses nothing when nothing moved", async () => {
      const groupId = layoutState().activeTabGroupId;
      const ids = addTabs(2, "f");
      openWindow.mockRejectedValueOnce(new Error("spawn failed"));
      const failure = vi.spyOn(toast, "failure").mockReturnValue("t");

      await useAppStore.getState().moveTabGroupToWindow(groupId, { kind: "new" });

      expect(windowTabIds()).toEqual(ids);
      expect(failure.mock.calls[0][0].title).toBe("Couldn't move 2 tabs to a new window");
      expect(useAppStore.getState().movingSessionIds).toEqual([]);
      expect(focusWindow).not.toHaveBeenCalled();
    });
  });

  describe("the emptied window", () => {
    it("closes a secondary window whose whole group moved out", async () => {
      runAsWindow("win-2");
      const groupId = layoutState().activeTabGroupId;
      addTabs(2, "s");
      await useAppStore
        .getState()
        .moveTabGroupToWindow(groupId, { kind: "existing", label: "main" });
      expect(windowTabIds()).toHaveLength(0);
      expect(closeWindow).toHaveBeenCalledTimes(1);
    });

    it("keeps a secondary window open while another group still holds tabs", async () => {
      runAsWindow("win-2");
      addTabs(1, "keep");
      const groupId = useAppStore.getState().addTabGroup("Out");
      addTabs(1, "out");
      await useAppStore
        .getState()
        .moveTabGroupToWindow(groupId, { kind: "existing", label: "main" });
      expect(closeWindow).not.toHaveBeenCalled();
    });

    it("keeps a secondary window open when a partial failure left tabs behind", async () => {
      runAsWindow("win-2");
      const groupId = layoutState().activeTabGroupId;
      addTabs(2, "h");
      sendHandoffToWindow.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("x"));
      vi.spyOn(toast, "failure").mockReturnValue("t");
      await useAppStore
        .getState()
        .moveTabGroupToWindow(groupId, { kind: "existing", label: "main" });
      expect(windowTabIds()).toHaveLength(1);
      expect(closeWindow).not.toHaveBeenCalled();
    });

    it("never closes the main window", async () => {
      const groupId = layoutState().activeTabGroupId;
      addTabs(2, "m");
      await useAppStore.getState().moveTabGroupToWindow(groupId, toWin2);
      expect(windowTabIds()).toHaveLength(0);
      expect(closeWindow).not.toHaveBeenCalled();
    });
  });
});
