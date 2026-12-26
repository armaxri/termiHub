/**
 * Save on every bulk close (#9148): each close that takes several tabs at once
 * lists its unsaved editors in the shared loss list with Save on each row and
 * "Save all and …", runs each editor's own save, and closes nothing when a save
 * does not write. The loss is said once, by the list, never again in prose.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { flushAsync } from "@/test/flushAsync";
import { toast } from "@/components/ui/Toast/toast";
import { registerEditorSave, type EditorSaveResult } from "@/utils/editorSave";
import type { SessionCloseConfirmRequest } from "@/types/terminal";
import type { CloseLossRows, WindowCloseRequest } from "@/types/window";
import { ConfirmSessionCloseDialog } from "./ConfirmSessionCloseDialog";
import { CloseWindowDecisionDialog } from "./CloseWindowDecisionDialog";
import { ConfirmWorkspaceLaunchDialog } from "@/components/WorkspaceSidebar/ConfirmWorkspaceLaunchDialog";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ destroy: () => Promise.resolve(), label: "win-2" }),
}));
const destroyWindowSafely = vi.fn(() => Promise.resolve());
vi.mock("@/utils/destroyWindow", () => ({
  destroyWindowSafely: () => destroyWindowSafely(),
}));
const quitWindowReady = vi.fn(() => Promise.resolve());
const cancelQuit = vi.fn(() => Promise.resolve());
vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    quitWindowReady: () => quitWindowReady(),
    cancelQuit: () => cancelQuit(),
  };
});

let container: HTMLDivElement;
let root: Root;
const unregister: Array<() => void> = [];

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const qa = (testId: string) =>
  Array.from(document.querySelectorAll(`[data-testid="${testId}"]`)) as HTMLElement[];

/** Register a save for `tabId` resolving to `result` (a spy). */
function editorSave(tabId: string, result: EditorSaveResult) {
  const save = vi.fn(() => Promise.resolve(result));
  unregister.push(registerEditorSave(tabId, save));
  return save;
}

/** Click and let the async saves settle. */
async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
    await Promise.resolve();
  });
  await flushAsync();
  await flushAsync();
}

const ROWS: CloseLossRows = {
  sessions: [
    {
      tabId: "t1",
      sessionId: "s1",
      title: "build",
      connectionType: "local",
      contentType: "terminal",
      outcome: "terminate",
      activity: { state: "running", program: "make" },
    },
  ],
  editors: [
    { tabId: "e1", title: "deploy.yaml" },
    { tabId: "e2", title: "nginx.conf" },
  ],
};

const removePanel = vi.fn();
const closeTabGroup = vi.fn();
const closeTab = vi.fn();
const launchWorkspace = vi.fn(() => Promise.resolve());
const endWindowSessions = vi.fn(() => Promise.resolve());

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({
    removePanel,
    closeTabGroup,
    closeTab,
    launchWorkspace,
    endWindowSessions,
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  while (unregister.length > 0) unregister.pop()?.();
  vi.clearAllMocks();
});

/** The bulk session-close requests, each with a dirty editor and no move. */
const SESSION_CLOSES: ReadonlyArray<{
  name: string;
  request: SessionCloseConfirmRequest;
  closed: () => unknown[];
}> = [
  {
    name: "panel",
    request: { kind: "panel", panelId: "p1", liveCount: 1, dirtyCount: 2, tabCount: 3, rows: ROWS },
    closed: () => removePanel.mock.calls,
  },
  {
    name: "group",
    request: {
      kind: "group",
      tabGroupId: "g1",
      label: "Staging",
      liveCount: 1,
      dirtyCount: 2,
      rows: ROWS,
    },
    closed: () => closeTabGroup.mock.calls,
  },
  {
    name: "tabs (Close others / to the right / all)",
    request: {
      kind: "tabs",
      panelId: "p1",
      tabIds: ["t1", "e1", "e2"],
      liveCount: 1,
      dirtyCount: 2,
      tabCount: 3,
      rows: ROWS,
    },
    // The tabs are not in the layout, so closeTabsNow closes nothing; the
    // request clearing is the close.
    closed: () => (useAppStore.getState().pendingSessionCloseConfirm ? [] : [true]),
  },
];

describe("bulk session closes offer Save (#9148)", () => {
  for (const { name, request, closed } of SESSION_CLOSES) {
    describe(name, () => {
      function open() {
        act(() => root.render(<ConfirmSessionCloseDialog />));
        act(() => useAppStore.getState().setPendingSessionCloseConfirm(request));
      }

      it("lists each editor with Save, and Save all and close as the primary", () => {
        open();
        expect(qa("close-loss-editor-row")).toHaveLength(2);
        expect(qa("close-loss-save")).toHaveLength(2);
        expect(qa("close-loss-session-row")).toHaveLength(1);
        expect(q("confirm-dialog-confirm").textContent).toBe("Save all and close");
        // The red close is still there, beside it.
        expect(q("confirm-dialog-alternate")).not.toBeNull();
      });

      it("says the loss once, in the list, not in the message", () => {
        open();
        const message = q("confirm-session-close-dialog").querySelector("[id]:not([data-testid])");
        const text = q("confirm-session-close-dialog").textContent ?? "";
        expect(text).toContain("loses what's marked below");
        expect(text).not.toMatch(/discard \d+ unsaved editor/);
        expect(text).not.toMatch(/end \d+ (other )?live session/);
        expect(message?.textContent ?? "").not.toContain("deploy.yaml");
      });

      it("a row's Save runs that editor's save and drops its row", async () => {
        const save = editorSave("e1", { saved: true });
        open();
        await click(qa("close-loss-save")[0]);
        expect(save).toHaveBeenCalledTimes(1);
        expect(qa("close-loss-editor-row")).toHaveLength(1);
        expect(q("confirm-session-close-dialog").textContent).not.toContain("deploy.yaml");
        expect(closed()).toHaveLength(0);
      });

      it("Save all saves every editor, then closes", async () => {
        const one = editorSave("e1", { saved: true });
        const two = editorSave("e2", { saved: true });
        open();
        await click(q("confirm-dialog-confirm"));
        expect(one).toHaveBeenCalledTimes(1);
        expect(two).toHaveBeenCalledTimes(1);
        expect(closed()).toHaveLength(1);
        expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
      });

      it("a failed save keeps the dialog open, says why and closes nothing", async () => {
        editorSave("e1", { saved: true });
        editorSave("e2", { saved: false, reason: "Permission denied" });
        open();
        await click(q("confirm-dialog-confirm"));
        expect(closed()).toHaveLength(0);
        expect(useAppStore.getState().pendingSessionCloseConfirm).not.toBeNull();
        expect(q("close-loss-save-error").textContent).toContain("Permission denied");
        // The saved one left; the failed one stays.
        expect(qa("close-loss-editor-row")).toHaveLength(1);
        expect(q("close-loss-editor-row").textContent).toContain("nginx.conf");
      });

      it("an editor with no mounted save fails, never closes", async () => {
        open();
        await click(q("confirm-dialog-confirm"));
        expect(closed()).toHaveLength(0);
        expect(qa("close-loss-save-error")).toHaveLength(2);
      });
    });
  }

  it("Close other groups, which moves the tabs, offers Save all above the list", async () => {
    const one = editorSave("e1", { saved: true });
    const two = editorSave("e2", { saved: true });
    act(() => root.render(<ConfirmSessionCloseDialog />));
    act(() =>
      useAppStore.getState().setPendingSessionCloseConfirm({
        kind: "groups",
        tabGroupIds: ["g2"],
        names: ["Prod"],
        keep: { tabGroupId: "g1", name: "Main" },
        liveCount: 1,
        dirtyCount: 2,
        rows: ROWS,
      })
    );
    expect(qa("close-loss-save")).toHaveLength(2);
    // Move tabs stays the primary, so Save all is the list's.
    expect(q("confirm-dialog-confirm").textContent).toContain("Move tabs to");
    await click(q("close-loss-save-all"));
    expect(one).toHaveBeenCalledTimes(1);
    expect(two).toHaveBeenCalledTimes(1);
    expect(qa("close-loss-editor-row")).toHaveLength(0);
    // Saving closes nothing: the dialog still asks.
    expect(closeTabGroup).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingSessionCloseConfirm).not.toBeNull();
  });
});

describe("workspace launch offers Save (#9148)", () => {
  function open() {
    act(() => root.render(<ConfirmWorkspaceLaunchDialog />));
    act(() =>
      useAppStore.getState().setPendingWorkspaceLaunch({
        id: "ws-2",
        name: "sshtest",
        loss: { liveCount: 1, runningCount: 1, rows: ROWS },
      })
    );
  }

  it("lists each editor with Save, and Save all and launch", () => {
    open();
    expect(qa("close-loss-save")).toHaveLength(2);
    // A session would end: Open in new window keeps it and leads (#9152);
    // Save all and launch is the red choice beside it.
    expect(q("confirm-launch-workspace-confirm").textContent).toBe("Open in new window");
    expect(q("confirm-launch-workspace-alternate").textContent).toBe("Save all and launch");
  });

  it("a failed save launches nothing and keeps the dialog", async () => {
    editorSave("e1", { saved: false, reason: "Save As was cancelled" });
    editorSave("e2", { saved: true });
    const failure = vi.spyOn(toast, "failure");
    open();
    await click(q("confirm-launch-workspace-alternate"));
    expect(launchWorkspace).not.toHaveBeenCalled();
    // The rows say why; no second, generic failure toast (#9152).
    expect(failure).not.toHaveBeenCalled();
    failure.mockRestore();
    expect(useAppStore.getState().pendingWorkspaceLaunch).not.toBeNull();
    expect(q("close-loss-save-error").textContent).toContain("Save As was cancelled");
  });

  it("Save all saves both editors, then launches", async () => {
    editorSave("e1", { saved: true });
    editorSave("e2", { saved: true });
    open();
    await click(q("confirm-launch-workspace-alternate"));
    expect(launchWorkspace).toHaveBeenCalledWith("ws-2");
  });
});

describe("window close and Quit offer Save (#9148, #9151)", () => {
  function open(overrides: Partial<WindowCloseRequest>) {
    act(() => root.render(<CloseWindowDecisionDialog />));
    act(() =>
      useAppStore.getState().setPendingWindowClose({
        sessions: ROWS.sessions,
        otherWindows: [],
        dirtyEditors: [
          { tabId: "e1", title: "deploy.yaml", movable: true },
          { tabId: "e2", title: "nginx.conf", movable: true },
        ],
        ...overrides,
      })
    );
  }

  it("Quit lists Save on each editor and leads with Save all and quit", () => {
    open({ mode: "quit" });
    expect(qa("close-loss-save")).toHaveLength(2);
    expect(q("close-window-decision-save-all").textContent).toBe("Save all and quit");
    expect(q("close-window-decision-end").textContent).toBe(
      "Quit, end 1 session and discard 2 editors"
    );
  });

  it("a failed save keeps the quit dialog open and does not agree to quit", async () => {
    editorSave("e1", { saved: false, reason: "Disk full" });
    editorSave("e2", { saved: true });
    open({ mode: "quit" });
    await click(q("close-window-decision-save-all"));
    expect(quitWindowReady).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWindowClose).not.toBeNull();
    expect(q("close-loss-save-error").textContent).toContain("Disk full");
    // The red button now discards only the one left.
    expect(q("close-window-decision-end").textContent).toBe(
      "Quit, end 1 session and discard 1 editor"
    );
  });

  it("Save all and quit saves both, then agrees to quit", async () => {
    editorSave("e1", { saved: true });
    editorSave("e2", { saved: true });
    open({ mode: "quit" });
    await click(q("close-window-decision-save-all"));
    expect(quitWindowReady).toHaveBeenCalledTimes(1);
  });

  it("closing the last window saves all, then ends the sessions and closes", async () => {
    editorSave("e1", { saved: true });
    editorSave("e2", { saved: true });
    open({});
    expect(q("close-window-decision-save-all").textContent).toBe("Save all and close");
    await click(q("close-window-decision-save-all"));
    expect(endWindowSessions).toHaveBeenCalledTimes(1);
    expect(destroyWindowSafely).toHaveBeenCalledTimes(1);
  });

  it("with a window to move to, Move stays primary and the list offers Save all", async () => {
    const one = editorSave("e1", { saved: true });
    open({ otherWindows: [{ label: "main" }] });
    expect(q("close-window-decision-move")).not.toBeNull();
    expect(q("close-window-decision-save-all")).toBeNull();
    expect(q("close-loss-save-all")).not.toBeNull();
    await click(qa("close-loss-save")[0]);
    expect(one).toHaveBeenCalledTimes(1);
    expect(qa("close-loss-editor-row")).toHaveLength(1);
    expect(destroyWindowSafely).not.toHaveBeenCalled();
  });

  it("the lead is one sentence; the rows carry the detail (#9151)", () => {
    open({ otherWindows: [{ label: "main" }] });
    const lead = q("close-window-decision-lead");
    expect(lead.textContent).toBe(
      "Move the tabs to keep everything, or close the window and lose what's marked below."
    );
    const dialog = q("close-window-decision-dialog").textContent ?? "";
    expect(dialog).not.toContain("unsaved editors: moving keeps");
    expect(dialog).not.toContain("This window owns");
  });
});
