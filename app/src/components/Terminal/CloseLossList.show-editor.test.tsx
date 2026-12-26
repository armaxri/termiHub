/**
 * "Show editor" on a close dialog row whose save failed (#9231): the reason
 * points into the editor, which the dialog hides, so the row offers a way
 * there. It cancels the close (nothing is lost), brings the editor's group,
 * panel and tab to the front and moves the focus into the editor.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { flushAsync } from "@/test/flushAsync";
import { installClock, type TimerHandle } from "@/utils/clock";
import { EDITOR_SAVE_UNAVAILABLE, SAVE_FAILED, registerEditorSave } from "@/utils/editorSave";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { sessionTabPanelId } from "@/components/SplitView/paneA11y";
import type { CloseLossRows } from "@/types/window";
import { ConfirmSessionCloseDialog } from "./ConfirmSessionCloseDialog";
import { CloseWindowDecisionDialog } from "./CloseWindowDecisionDialog";
import { UnsavedTabCloseDialog } from "./UnsavedTabCloseDialog";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ destroy: () => Promise.resolve(), label: "main" }),
}));
vi.mock("@/utils/destroyWindow", () => ({ destroyWindowSafely: () => Promise.resolve() }));
const cancelQuit = vi.fn(() => Promise.resolve());
vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return { ...actual, quitWindowReady: () => Promise.resolve(), cancelQuit: () => cancelQuit() };
});
vi.mock("@/store/layoutSelectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/store/layoutSelectors")>();
  return { ...actual, getLayoutTabGroups: vi.fn(() => []) };
});

let container: HTMLDivElement;
let root: Root;
let editorPane: HTMLDivElement;
const unregister: Array<() => void> = [];
const setActiveTab = vi.fn();
const setActiveTabGroup = vi.fn();

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const qa = (testId: string) =>
  Array.from(document.querySelectorAll(`[data-testid="${testId}"]`)) as HTMLElement[];

/** Click and let the async saves settle. */
async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
    await Promise.resolve();
  });
  await flushAsync();
}

/** Click "Show editor", then run the focus it defers until the dialog is gone. */
async function showEditor() {
  const deferred: Array<() => void> = [];
  const restore = installClock({
    setTimeout: (callback) => {
      deferred.push(callback as () => void);
      return 0 as unknown as TimerHandle;
    },
  });
  try {
    await click(q("close-loss-show-editor"));
  } finally {
    restore();
  }
  act(() => deferred.forEach((run) => run()));
}

const ROWS: CloseLossRows = {
  sessions: [],
  editors: [
    { tabId: "e1", title: "deploy.yaml" },
    { tabId: "e2", title: "nginx.conf" },
  ],
};

/** The reasons a save gives that only the editor can resolve. */
const REASONS = [
  EDITOR_SAVE_UNAVAILABLE,
  SAVE_FAILED,
  "The file changed on disk. Answer the editor's question.",
  "Enter the password in the editor to save it.",
];

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ setActiveTab, setActiveTabGroup, removePanel: vi.fn() });
  // "e1" lives in a hidden group: group-2, panel-9.
  vi.mocked(getLayoutTabGroups).mockReturnValue([
    { id: "group-1", rootPanel: { type: "leaf", id: "panel-1", tabs: [{ id: "t1" }] } },
    { id: "group-2", rootPanel: { type: "leaf", id: "panel-9", tabs: [{ id: "e1" }] } },
  ] as never);
  // The editor's tab panel, with its text input, as SplitView renders it.
  editorPane = document.createElement("div");
  editorPane.id = sessionTabPanelId("e1");
  editorPane.innerHTML =
    '<div class="monaco-editor"><textarea data-testid="buffer"></textarea></div>';
  document.body.appendChild(editorPane);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  editorPane.remove();
  while (unregister.length > 0) unregister.pop()?.();
  vi.clearAllMocks();
});

function failSave(tabId: string, reason: string) {
  unregister.push(registerEditorSave(tabId, () => Promise.resolve({ saved: false, reason })));
}

function openPanelClose() {
  act(() => root.render(<ConfirmSessionCloseDialog />));
  act(() =>
    useAppStore.getState().setPendingSessionCloseConfirm({
      kind: "panel",
      panelId: "p1",
      liveCount: 0,
      dirtyCount: 2,
      tabCount: 2,
      rows: ROWS,
    })
  );
}

describe("Show editor on a failed close-time save (#9231)", () => {
  it("is not offered before a save failed", () => {
    openPanelClose();
    expect(qa("close-loss-editor-row")).toHaveLength(2);
    expect(qa("close-loss-show-editor")).toHaveLength(0);
  });

  for (const reason of REASONS) {
    it(`is offered on the failed row only: "${reason}"`, async () => {
      // "e1" has no registered save unless this reason comes from its editor.
      if (reason !== EDITOR_SAVE_UNAVAILABLE) failSave("e1", reason);
      openPanelClose();
      await click(qa("close-loss-save")[0]);

      expect(q("close-loss-save-error").textContent).toContain(reason);
      const show = qa("close-loss-show-editor");
      expect(show).toHaveLength(1);
      expect(show[0].textContent).toBe("Show editor");
      expect(show[0].getAttribute("aria-label")).toBe("Show editor of deploy.yaml");
      // Described by the reason, the same as Save.
      expect(show[0].getAttribute("aria-describedby")).toBe(q("close-loss-save-error").id);
    });
  }

  it("cancels the close, shows the editor's tab in its group and focuses the editor", async () => {
    failSave("e1", SAVE_FAILED);
    openPanelClose();
    await click(qa("close-loss-save")[0]);
    await showEditor();

    // The close is cancelled, so nothing is lost.
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
    expect(q("confirm-session-close-dialog")).toBeNull();
    expect(setActiveTabGroup).toHaveBeenCalledWith("group-2");
    expect(setActiveTab).toHaveBeenCalledWith("e1", "panel-9");
    expect(document.activeElement).toBe(q("buffer"));
  });

  it("the window close offers it too and cancels the close", async () => {
    failSave("e1", SAVE_FAILED);
    act(() => root.render(<CloseWindowDecisionDialog />));
    act(() =>
      useAppStore.getState().setPendingWindowClose({
        mode: "quit",
        sessions: [],
        otherWindows: [],
        dirtyEditors: [{ tabId: "e1", title: "deploy.yaml", movable: true }],
      })
    );
    await click(q("close-loss-save"));
    await showEditor();

    expect(useAppStore.getState().pendingWindowClose).toBeNull();
    expect(cancelQuit).toHaveBeenCalledTimes(1);
    expect(setActiveTab).toHaveBeenCalledWith("e1", "panel-9");
  });

  it("the tab strip's unsaved close offers it and keeps the tab", async () => {
    failSave("e1", SAVE_FAILED);
    const onCancel = vi.fn();
    const onClose = vi.fn();
    act(() =>
      root.render(
        <UnsavedTabCloseDialog
          tab={{ id: "e1", title: "deploy.yaml" }}
          onClose={onClose}
          onCancel={onCancel}
        />
      )
    );
    await click(q("close-loss-save"));
    await showEditor();

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(setActiveTab).toHaveBeenCalledWith("e1", "panel-9");
  });
});
