/**
 * "Move to window" feedback (#8682): the destination is focused, a failed move
 * keeps the tab and says why, and a secondary window the move emptied closes,
 * whether the tab went through the menu or was dragged.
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
import { tearOffTab, type TearOffOps } from "@/components/SplitView/tearOffTab";
import { useAppStore } from "./appStore";
import { collectWindowTabs } from "./layoutHelpers";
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

/** Seed `count` live terminal tabs and return the first tab's ids. */
function seedTabs(count: number): { tabId: string; panelId: string } {
  for (let i = 0; i < count; i += 1) {
    const id = useAppStore.getState().addTab(`bash ${i}`, "local");
    useAppStore.getState().setTabSessionId(id, `sess-${i}`);
  }
  const leaf = getAllLeaves(layoutState().rootPanel)[0];
  return { tabId: leaf.tabs[0].id, panelId: leaf.id };
}

function tabIds(): string[] {
  return getAllLeaves(layoutState().rootPanel).flatMap((l) => l.tabs.map((t) => t.id));
}

/** The tear-off operations of this window, over the real store. */
function dragOps(target: string): TearOffOps {
  return {
    windowAtDropPoint: () => Promise.resolve(target),
    moveTabToWindow: (tabId, fromPanelId, t) =>
      useAppStore.getState().moveTabToWindow(tabId, fromPanelId, t),
    moveWindowToDropPoint: () => Promise.resolve(),
    isSecondaryWindow: () => getCurrentWindow().label !== "main",
    windowTabCount: () => collectWindowTabs(useAppStore.getState()).length,
  };
}

const toMain = { kind: "existing", label: "main" } as const;

describe("moveTabToWindow feedback (#8682)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    runAsWindow("main");
    openWindow.mockResolvedValue("win-9");
    sendHandoffToWindow.mockResolvedValue(undefined);
    focusWindow.mockResolvedValue(undefined);
    closeWindow.mockResolvedValue(undefined);
  });

  it("focuses the destination window after the move", async () => {
    const { tabId, panelId } = seedTabs(2);
    await useAppStore
      .getState()
      .moveTabToWindow(tabId, panelId, { kind: "existing", label: "win-2" });
    expect(focusWindow).toHaveBeenCalledWith("win-2");
  });

  it("does not focus anything when the move failed", async () => {
    const { tabId, panelId } = seedTabs(2);
    sendHandoffToWindow.mockRejectedValueOnce(new Error("closed"));
    vi.spyOn(toast, "failure").mockReturnValue("t");
    await useAppStore
      .getState()
      .moveTabToWindow(tabId, panelId, { kind: "existing", label: "win-2" });
    expect(focusWindow).not.toHaveBeenCalled();
  });

  it("keeps the tab and shows the failure toast with a Retry when the move fails", async () => {
    const { tabId, panelId } = seedTabs(2);
    const title = getAllLeaves(layoutState().rootPanel)[0].tabs[0].title;
    const err = new Error('the window "win-2" is closed or closing');
    sendHandoffToWindow.mockRejectedValueOnce(err);
    const failure = vi.spyOn(toast, "failure").mockReturnValue("t");

    await useAppStore
      .getState()
      .moveTabToWindow(tabId, panelId, { kind: "existing", label: "win-2" });

    expect(tabIds()).toContain(tabId);
    expect(useAppStore.getState().movingSessionIds).not.toContain("sess-0");
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: `Couldn't move “${title}” to Window 2`, reason: err })
    );

    // Retry runs the same move again, and this time it lands.
    const { retry } = failure.mock.calls[0][0] as { retry: () => void };
    retry();
    await vi.waitFor(() => expect(tabIds()).not.toContain(tabId));
    expect(focusWindow).toHaveBeenCalledWith("win-2");
  });

  it("names a new window in the failure toast", async () => {
    const { tabId, panelId } = seedTabs(1);
    openWindow.mockRejectedValueOnce(new Error("spawn failed"));
    const failure = vi.spyOn(toast, "failure").mockReturnValue("t");
    await useAppStore.getState().moveTabToWindow(tabId, panelId, { kind: "new" });
    expect(failure.mock.calls[0][0].title).toMatch(/to a new window$/);
    expect(tabIds()).toContain(tabId);
  });

  describe("a secondary window the move emptied", () => {
    it("closes after a menu move of its last tab", async () => {
      runAsWindow("win-2");
      const { tabId, panelId } = seedTabs(1);
      await useAppStore.getState().moveTabToWindow(tabId, panelId, toMain);
      expect(closeWindow).toHaveBeenCalledTimes(1);
    });

    it("closes after a drag of its last tab onto another window", async () => {
      runAsWindow("win-2");
      const { tabId, panelId } = seedTabs(1);
      await tearOffTab(tabId, panelId, { x: -40, y: 40 }, dragOps("main"));
      expect(sendHandoffToWindow.mock.calls[0][0]).toBe("main");
      expect(closeWindow).toHaveBeenCalledTimes(1);
    });

    it("closes after a menu move of its last tab to a new window", async () => {
      runAsWindow("win-2");
      const { tabId, panelId } = seedTabs(1);
      await useAppStore.getState().moveTabToWindow(tabId, panelId, { kind: "new" });
      expect(closeWindow).toHaveBeenCalledTimes(1);
    });

    it("stays open while it still holds tabs, by menu and by drag", async () => {
      runAsWindow("win-2");
      const first = seedTabs(3);
      await useAppStore.getState().moveTabToWindow(first.tabId, first.panelId, toMain);
      const next = getAllLeaves(layoutState().rootPanel)[0];
      await tearOffTab(next.tabs[0].id, next.id, { x: -40, y: 40 }, dragOps("main"));
      expect(closeWindow).not.toHaveBeenCalled();
    });

    it("stays open when the move failed and the tab stayed, by menu and by drag", async () => {
      runAsWindow("win-2");
      const { tabId, panelId } = seedTabs(1);
      vi.spyOn(toast, "failure").mockReturnValue("t");
      sendHandoffToWindow.mockRejectedValue(new Error("closed"));
      await useAppStore.getState().moveTabToWindow(tabId, panelId, toMain);
      await tearOffTab(tabId, panelId, { x: -40, y: 40 }, dragOps("main"));
      expect(tabIds()).toContain(tabId);
      expect(closeWindow).not.toHaveBeenCalled();
    });
  });

  it("never closes the main window, by menu or by drag", async () => {
    const { tabId, panelId } = seedTabs(1);
    await useAppStore
      .getState()
      .moveTabToWindow(tabId, panelId, { kind: "existing", label: "win-2" });
    const again = seedTabs(1);
    await tearOffTab(again.tabId, again.panelId, { x: -40, y: 40 }, dragOps("win-2"));
    expect(tabIds()).toHaveLength(0);
    expect(closeWindow).not.toHaveBeenCalled();
  });
});
