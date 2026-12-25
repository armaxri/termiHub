/**
 * "Move all tabs to window ▸" (#8698): every tab of this window, across its
 * tab groups, moves through the bulk hand-off and the move ends like a single
 * tab's: the destination is focused, an emptied secondary window closes, the
 * main window never does, and a part-way failure keeps the rest with one Retry
 * toast. It runs the shared move-many path (`tabWindowMoves`, #8685).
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
import { useAppStore } from "./appStore";
import { collectWindowTabs } from "./layoutHelpers";
import { layoutState } from "@/test/layoutState";

const closeWindow = vi.fn();

/** Run this test's store as the window labelled `label`. */
function runAsWindow(label: string): void {
  vi.mocked(getCurrentWindow).mockReturnValue({
    label,
    close: closeWindow,
  } as unknown as ReturnType<typeof getCurrentWindow>);
}

/** Seed two live terminal tabs in the first group and one in a second group. */
function seedTwoGroups(): void {
  for (let i = 0; i < 2; i += 1) {
    const id = useAppStore.getState().addTab(`bash ${i}`, "local");
    useAppStore.getState().setTabSessionId(id, `sess-${i}`);
  }
  useAppStore.getState().addTabGroup();
  const id = useAppStore.getState().addTab("bash 2", "local");
  useAppStore.getState().setTabSessionId(id, "sess-2");
}

function windowTabTitles(): string[] {
  return collectWindowTabs(useAppStore.getState()).map((t) => t.title);
}

const toMain = { kind: "existing", label: "main" } as const;

describe("moveAllTabsToWindow (#8698)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    runAsWindow("win-2");
    openWindow.mockResolvedValue("win-9");
    sendHandoffToWindow.mockResolvedValue(undefined);
    focusWindow.mockResolvedValue(undefined);
    closeWindow.mockResolvedValue(undefined);
  });

  it("hands every tab of every group to the destination and focuses it", async () => {
    seedTwoGroups();
    await useAppStore.getState().moveAllTabsToWindow(toMain);
    expect(sendHandoffToWindow).toHaveBeenCalledTimes(3);
    for (const call of sendHandoffToWindow.mock.calls) expect(call[0]).toBe("main");
    expect(windowTabTitles()).toEqual([]);
    expect(focusWindow).toHaveBeenCalledWith("main");
  });

  it("closes the emptied secondary window", async () => {
    seedTwoGroups();
    await useAppStore.getState().moveAllTabsToWindow(toMain);
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it("never closes the main window; it stays open with one empty group", async () => {
    runAsWindow("main");
    seedTwoGroups();
    await useAppStore.getState().moveAllTabsToWindow({ kind: "existing", label: "win-2" });
    expect(windowTabTitles()).toEqual([]);
    expect(closeWindow).not.toHaveBeenCalled();
    expect(layoutState().tabGroups).toHaveLength(1);
    expect(focusWindow).toHaveBeenCalledWith("win-2");
  });

  it("seeds a new window with the first tab and queues the rest for it", async () => {
    seedTwoGroups();
    await useAppStore.getState().moveAllTabsToWindow({ kind: "new" });
    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(sendHandoffToWindow).toHaveBeenCalledTimes(2);
    for (const call of sendHandoffToWindow.mock.calls) expect(call[0]).toBe("win-9");
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it("keeps the tabs that did not arrive and shows one toast with a Retry", async () => {
    seedTwoGroups();
    const err = new Error("the window “main” is closed or closing");
    sendHandoffToWindow.mockResolvedValueOnce(undefined).mockRejectedValueOnce(err);
    const failure = vi.spyOn(toast, "failure").mockReturnValue("t");

    await useAppStore.getState().moveAllTabsToWindow(toMain);

    expect(windowTabTitles()).toEqual(["bash 1", "bash 2"]);
    expect(useAppStore.getState().movingSessionIds).toEqual(["sess-0"]);
    expect(closeWindow).not.toHaveBeenCalled();
    expect(focusWindow).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledTimes(1);
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't move 2 of 3 tabs to Main window", reason: err })
    );

    // Retry moves the rest, and the emptied window then closes.
    const { retry } = failure.mock.calls[0][0] as { retry: () => void };
    retry();
    await vi.waitFor(() => expect(closeWindow).toHaveBeenCalledTimes(1));
    expect(windowTabTitles()).toEqual([]);
  });

  it("retries into the new window that already took the first tabs", async () => {
    seedTwoGroups();
    sendHandoffToWindow.mockRejectedValueOnce(new Error("busy"));
    const failure = vi.spyOn(toast, "failure").mockReturnValue("t");

    await useAppStore.getState().moveAllTabsToWindow({ kind: "new" });

    expect(failure.mock.calls[0][0].title).toBe("Couldn't move 2 of 3 tabs to Window 9");
    const { retry } = failure.mock.calls[0][0] as { retry: () => void };
    retry();
    await vi.waitFor(() => expect(closeWindow).toHaveBeenCalledTimes(1));
    expect(openWindow).toHaveBeenCalledTimes(1);
  });

  it("keeps an unsaved editor that cannot travel, moves the rest and says why", async () => {
    seedTwoGroups();
    // A dirty file editor whose buffer is not readable cannot carry its edits.
    useAppStore.getState().openEditorTab("/etc/notes", false);
    const editor = collectWindowTabs(useAppStore.getState()).find(
      (t) => t.editorMeta?.filePath === "/etc/notes"
    );
    useAppStore.getState().setEditorDirty(editor!.id, true);
    const failure = vi.spyOn(toast, "failure").mockReturnValue("t");

    await useAppStore.getState().moveAllTabsToWindow(toMain);

    expect(windowTabTitles()).toEqual([editor!.title]);
    expect(closeWindow).not.toHaveBeenCalled();
    expect(focusWindow).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't move 1 of 4 tabs to Main window",
        reason: new Error(`Save or discard “${editor!.title}” first`),
      })
    );
  });

  it("drops the tab groups it emptied and keeps the window's last one", async () => {
    runAsWindow("main");
    seedTwoGroups();
    await useAppStore.getState().moveAllTabsToWindow({ kind: "new" });
    expect(layoutState().tabGroups).toHaveLength(1);
    expect(windowTabTitles()).toEqual([]);
  });
});
