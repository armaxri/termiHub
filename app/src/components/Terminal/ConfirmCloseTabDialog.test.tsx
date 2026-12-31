import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { registerEditorSave, type EditorSaveResult } from "@/utils/editorSave";
import { flushAsync } from "@/test/flushAsync";
import { CONTEXT_COMMANDS } from "@/services/contextCommands";
import { ConfirmCloseTabDialog } from "./ConfirmCloseTabDialog";
import { layoutState } from "@/test/layoutState";

let container: HTMLDivElement;
let root: Root;
const unregister: Array<() => void> = [];

const UNSAVED_DIALOG = '[data-testid="unsaved-editor-close-dialog"]';
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

/** Add a tab of `contentType`, mark it dirty, and return its ids. */
function addDirtyTab(title: string, contentType: "log-viewer" | "terminal" | "editor") {
  if (contentType === "terminal") useAppStore.getState().addTab(title, "local");
  else useAppStore.getState().addTab(title, "local", undefined, { contentType });
  const panel = getAllLeaves(layoutState().rootPanel)[0];
  const tabId = panel.tabs[panel.tabs.length - 1].id;
  useAppStore.setState({ editorDirtyTabs: { [tabId]: true } });
  return { tabId, panelId: panel.id };
}

function requestTabClose(tabId: string, panelId: string, label: string) {
  act(() => {
    useAppStore.getState().setPendingShortcutCloseConfirm({
      kind: "tab",
      tabId,
      panelId,
      label,
      unsaved: true,
    });
  });
}

describe("ConfirmCloseTabDialog", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    unregister.splice(0).forEach((u) => u());
    vi.clearAllMocks();
  });

  it("renders nothing when no pending request", () => {
    render(<ConfirmCloseTabDialog />);
    expect(document.querySelector('[data-testid="confirm-close-tab-dialog"]')).toBeNull();
    expect(document.querySelector(UNSAVED_DIALOG)).toBeNull();
  });

  describe("unsaved tab: the tab X's dialog (#9920)", () => {
    it("the close-tab shortcut on a dirty tab without its own prompt shows the shared dialog with Save", () => {
      const { panelId } = addDirtyTab("Diag", "log-viewer");
      useAppStore.getState().setActivePanel(panelId);
      render(<ConfirmCloseTabDialog />);

      act(() => {
        CONTEXT_COMMANDS["close-tab"].run();
      });

      const dialog = document.querySelector(UNSAVED_DIALOG);
      expect(dialog).toBeTruthy();
      expect(dialog?.textContent).toContain("Unsaved changes");
      // The shared loss list names the tab, with its own Save (#9148).
      const row = dialog?.querySelector('[data-testid="close-loss-editor-row"]');
      expect(row?.textContent).toContain("Diag");
      expect(dialog?.querySelector('[data-testid="close-loss-save"]')).toBeTruthy();
      expect(q("confirm-dialog-confirm").textContent).toContain("Save and close");
      // Never the old shortcut-only "Close anyway" confirm.
      expect(document.querySelector('[data-testid="confirm-close-tab-dialog"]')).toBeNull();
      expect(document.body.textContent).not.toContain("Close anyway");
      expect(getAllLeaves(layoutState().rootPanel)[0].tabs).toHaveLength(1);
    });

    it("Cancel clears the request and leaves the tab open", () => {
      const { tabId, panelId } = addDirtyTab("Diag", "log-viewer");
      render(<ConfirmCloseTabDialog />);
      requestTabClose(tabId, panelId, "Diag");

      act(() => q("confirm-dialog-cancel").click());

      expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
      expect(document.querySelector(UNSAVED_DIALOG)).toBeNull();
      expect(getAllLeaves(layoutState().rootPanel)[0].tabs).toHaveLength(1);
    });

    it("Discard changes closes a non-session tab and clears the request", () => {
      const { tabId, panelId } = addDirtyTab("Diag", "log-viewer");
      render(<ConfirmCloseTabDialog />);
      requestTabClose(tabId, panelId, "Diag");

      act(() => q("confirm-dialog-alternate").click());

      expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
      expect(getAllLeaves(layoutState().rootPanel)[0].tabs).toHaveLength(0);
    });

    it("Save and close runs the editor's save, then closes the tab", async () => {
      const { tabId, panelId } = addDirtyTab("Diag", "log-viewer");
      const save = vi.fn(() => Promise.resolve<EditorSaveResult>({ saved: true }));
      unregister.push(registerEditorSave(tabId, save));
      render(<ConfirmCloseTabDialog />);
      requestTabClose(tabId, panelId, "Diag");

      await act(async () => {
        q("confirm-dialog-confirm").click();
        await Promise.resolve();
      });
      await flushAsync();
      await flushAsync();

      expect(save).toHaveBeenCalledTimes(1);
      expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
      expect(getAllLeaves(layoutState().rootPanel)[0].tabs).toHaveLength(0);
    });

    it("Discard on a dirty live terminal continues to the live-session confirm (#5189)", () => {
      const { tabId, panelId } = addDirtyTab("Shell", "terminal");
      render(<ConfirmCloseTabDialog />);
      requestTabClose(tabId, panelId, "Shell");

      act(() => q("confirm-dialog-alternate").click());

      expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
      expect(getAllLeaves(layoutState().rootPanel)[0].tabs).toHaveLength(1);
      expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
        kind: "tab",
        tabId,
        trigger: "shortcut",
      });
    });
  });

  it("for tab-group kind, confirm closes the tab group", () => {
    useAppStore.getState().addTabGroup("Group Beta");
    const groupsBefore = layoutState().tabGroups.length;
    const targetId = layoutState().activeTabGroupId;

    render(<ConfirmCloseTabDialog />);

    act(() => {
      useAppStore.getState().setPendingShortcutCloseConfirm({
        kind: "tab-group",
        tabGroupId: targetId,
        label: "Group Beta",
      });
    });

    const dialog = document.querySelector('[data-testid="confirm-close-tab-dialog"]');
    expect(dialog?.textContent).toContain("Group Beta");

    act(() => {
      (
        document.querySelector('[data-testid="confirm-close-tab-group-confirm"]') as HTMLElement
      ).click();
    });

    expect(layoutState().tabGroups).toHaveLength(groupsBefore - 1);
    expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
  });

  it("for tab-group kind, cancel keeps the tab group", () => {
    useAppStore.getState().addTabGroup("Group Beta");
    const groupsBefore = layoutState().tabGroups.length;

    render(<ConfirmCloseTabDialog />);
    act(() => {
      useAppStore.getState().setPendingShortcutCloseConfirm({
        kind: "tab-group",
        tabGroupId: layoutState().activeTabGroupId,
        label: "Group Beta",
      });
    });

    act(() => q("confirm-close-tab-group-cancel").click());

    expect(layoutState().tabGroups).toHaveLength(groupsBefore);
    expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
  });
});
