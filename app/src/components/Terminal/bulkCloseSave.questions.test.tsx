/**
 * A bulk close's save that stops to ask in the editor (#9254): the file changed
 * on disk (the save question) or a sudo save wants the password. The close
 * dialog steps aside while that question is up, so only one dialog shows, and
 * comes back once it is answered with the row showing the answer: gone when
 * the write landed, the new reason when it did not. No second Save is needed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { flushAsync } from "@/test/flushAsync";
import { registerEditorSave, type EditorSaveResult } from "@/utils/editorSave";
import type { SessionCloseConfirmRequest } from "@/types/terminal";
import type { CloseLossRows } from "@/types/window";
import { ConfirmSessionCloseDialog } from "./ConfirmSessionCloseDialog";
import { UnsavedTabCloseDialog } from "./UnsavedTabCloseDialog";

const CONFLICT = "The file changed on disk. Answer the editor's question.";
const SUDO = "Enter the password in the editor to save it.";

let container: HTMLDivElement;
let root: Root;
const unregister: Array<() => void> = [];

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const qa = (testId: string) =>
  Array.from(document.querySelectorAll(`[data-testid="${testId}"]`)) as HTMLElement[];

/**
 * Register a save for `tabId` that stops to ask with `reason`; `answer`
 * settles the question with what it came to.
 */
function askingSave(tabId: string, reason: string) {
  let answer: (result: EditorSaveResult) => void = () => {};
  const answered = new Promise<EditorSaveResult>((resolve) => {
    answer = resolve;
  });
  const save = vi.fn(() => Promise.resolve<EditorSaveResult>({ saved: false, reason, answered }));
  unregister.push(registerEditorSave(tabId, save));
  return {
    save,
    answer: async (result: EditorSaveResult) => {
      await act(async () => {
        answer(result);
        await Promise.resolve();
      });
      await flushAsync();
      await flushAsync();
    },
  };
}

/** Register a save for `tabId` that writes. */
function savingSave(tabId: string) {
  const save = vi.fn(() => Promise.resolve<EditorSaveResult>({ saved: true }));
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
  sessions: [],
  editors: [
    { tabId: "e1", title: "deploy.yaml" },
    { tabId: "e2", title: "nginx.conf" },
  ],
};

const PANEL: SessionCloseConfirmRequest = {
  kind: "panel",
  panelId: "p1",
  liveCount: 0,
  dirtyCount: 2,
  tabCount: 2,
  rows: ROWS,
};

const removePanel = vi.fn();

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ removePanel });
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

function openPanelClose() {
  act(() => root.render(<ConfirmSessionCloseDialog />));
  act(() => useAppStore.getState().setPendingSessionCloseConfirm(PANEL));
}

/** The Save of the row named `title`. */
function rowSave(title: string): HTMLElement {
  const row = qa("close-loss-editor-row").find((r) => r.textContent?.includes(title));
  return row?.querySelector('[data-testid="close-loss-save"]') as HTMLElement;
}

describe("a bulk close's save that asks in the editor (#9254)", () => {
  it("conflict: the dialog steps aside, then the row leaves once Overwrite wrote", async () => {
    const { answer } = askingSave("e1", CONFLICT);
    openPanelClose();
    await click(rowSave("deploy.yaml"));

    // Only the editor's question shows: the close dialog is not on screen.
    expect(q("confirm-session-close-dialog")).toBeNull();
    expect(useAppStore.getState().pendingSessionCloseConfirm).not.toBeNull();

    await answer({ saved: true });
    expect(q("confirm-session-close-dialog")).not.toBeNull();
    expect(qa("close-loss-editor-row")).toHaveLength(1);
    expect(q("close-loss-editor-row").textContent).toContain("nginx.conf");
    expect(q("close-loss-save-error")).toBeNull();
    expect(removePanel).not.toHaveBeenCalled();
  });

  it("conflict: a cancelled question brings the dialog back with the new reason", async () => {
    const { answer } = askingSave("e1", CONFLICT);
    openPanelClose();
    await click(rowSave("deploy.yaml"));
    expect(q("confirm-session-close-dialog")).toBeNull();

    await answer({ saved: false, reason: "Not saved. The editor's question was cancelled." });
    expect(q("confirm-session-close-dialog")).not.toBeNull();
    const error = q("close-loss-save-error").textContent ?? "";
    expect(error).toContain("question was cancelled");
    expect(error).not.toContain(CONFLICT);
  });

  it("sudo: a failed password shows the new reason, not the password prompt hint", async () => {
    const { answer } = askingSave("e1", SUDO);
    openPanelClose();
    await click(rowSave("deploy.yaml"));
    expect(q("confirm-session-close-dialog")).toBeNull();

    await answer({ saved: false, reason: "Incorrect sudo password: 3 attempts failed." });
    expect(q("confirm-session-close-dialog")).not.toBeNull();
    const error = q("close-loss-save-error").textContent ?? "";
    expect(error).toContain("Incorrect sudo password");
    expect(error).not.toContain(SUDO);
    expect(qa("close-loss-editor-row")).toHaveLength(2);
  });

  it("sudo: Save all and close waits for the password, then saves the rest and closes", async () => {
    const { answer } = askingSave("e1", SUDO);
    const second = savingSave("e2");
    openPanelClose();
    await click(q("confirm-dialog-confirm"));

    expect(q("confirm-session-close-dialog")).toBeNull();
    // The next save waits for the answer, so two questions never stack.
    expect(second).not.toHaveBeenCalled();

    await answer({ saved: true });
    expect(second).toHaveBeenCalledTimes(1);
    expect(removePanel).toHaveBeenCalledWith("p1");
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
  });

  it("the single-tab close dialog steps aside the same way", async () => {
    const { answer } = askingSave("e1", CONFLICT);
    const onClose = vi.fn();
    act(() =>
      root.render(
        <UnsavedTabCloseDialog
          tab={{ id: "e1", title: "deploy.yaml" }}
          onClose={onClose}
          onCancel={() => {}}
        />
      )
    );
    await click(q("confirm-dialog-confirm"));
    expect(q("unsaved-editor-close-dialog")).toBeNull();

    await answer({ saved: true });
    expect(onClose).toHaveBeenCalledWith("e1");
  });
});
