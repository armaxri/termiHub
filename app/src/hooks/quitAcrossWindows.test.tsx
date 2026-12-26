/**
 * One quit decision across windows (#9150): with several windows that would
 * lose something, the window that leads the quit shows one dialog grouped by
 * window; the others send their losses there instead of a hidden dialog each.
 *
 * Each window is its own webview, so the tests play one window at a time: the
 * store's `windowLabel` says which, and the window-to-window events are the
 * mocked `emit` calls and the handlers they reach.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const quitWindowReady = vi.fn();
const quitWindowPrompting = vi.fn();
const quitWindowListening = vi.fn();
const quitLeadWindow = vi.fn();
const focusWindow = vi.fn();
const cancelQuit = vi.fn();
const quitRequestReason = vi.fn();

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  closeTerminal: vi.fn(() => Promise.resolve()),
  detachPersistentTab: vi.fn(() => Promise.resolve()),
  quitWindowReady: (...args: unknown[]) => quitWindowReady(...args),
  quitWindowPrompting: (...args: unknown[]) => quitWindowPrompting(...args),
  quitWindowListening: (...args: unknown[]) => quitWindowListening(...args),
  quitLeadWindow: (...args: unknown[]) => quitLeadWindow(...args),
  focusWindow: (...args: unknown[]) => focusWindow(...args),
  cancelQuit: (...args: unknown[]) => cancelQuit(...args),
  quitRequestReason: (...args: unknown[]) => quitRequestReason(...args),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ destroy: vi.fn(() => Promise.resolve()), label: "main" }),
}));

import { emit } from "@tauri-apps/api/event";
import { useAppStore } from "@/store/appStore";
import { CloseWindowDecisionDialog } from "@/components/Terminal/CloseWindowDecisionDialog";
import type { WindowCloseRequest } from "@/types/window";
import { registerEditorSave } from "@/utils/editorSave";
import { handleAppQuitCancelled, handleAppQuitRequested } from "./useAppQuitRequests";
import {
  QUIT_CONFIRMED_EVENT,
  QUIT_EDITOR_SAVED_EVENT,
  QUIT_LEAD_LISTS_WITHIN_MS,
  QUIT_LOSSES_EVENT,
  QUIT_SAVE_EDITOR_EVENT,
  handleEditorSaved,
  handleLossesFromWindow,
  handleLossesListed,
  handleQuitConfirmed,
  handleSaveEditorRequest,
  resetQuitAcrossWindowsForTests,
  type QuitLossesMessage,
  type QuitSaveEditorMessage,
} from "./quitAcrossWindows";

const emitMock = vi.mocked(emit);

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const all = (testId: string) =>
  Array.from(document.querySelectorAll(`[data-testid="${testId}"]`)) as HTMLElement[];

/** The payloads `emit` sent for `event`. */
function sent<T>(event: string): T[] {
  return emitMock.mock.calls.filter(([name]) => name === event).map(([, payload]) => payload as T);
}

/** Let the queued `emit` calls and awaited answers run. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

function seedLiveTab(title: string, sessionId: string): string {
  return useAppStore.getState().addTab(title, "local", undefined, { sessionId });
}

/** Window 2's losses: one live shell and one unsaved editor. */
const WINDOW_2_LOSSES: WindowCloseRequest = {
  sessions: [
    {
      tabId: "tab-1",
      title: "deploy",
      connectionType: "local",
      contentType: "terminal",
      sessionId: "s-w2",
      outcome: "terminate",
    },
  ],
  otherWindows: [],
  mode: "quit",
  dirtyEditors: [{ tabId: "tab-2", title: "notes.md" }],
};

const fromWindow2: QuitLossesMessage = { lead: "main", from: "win-2", request: WINDOW_2_LOSSES };

let container: HTMLDivElement;
let root: Root;

function renderDialog() {
  act(() => root.render(<CloseWindowDecisionDialog />));
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ windowLabel: "main" });
  resetQuitAcrossWindowsForTests();
  emitMock.mockClear();
  quitWindowReady.mockReset().mockResolvedValue(undefined);
  quitWindowPrompting.mockReset().mockResolvedValue(undefined);
  quitWindowListening.mockReset().mockResolvedValue(false);
  quitLeadWindow.mockReset().mockResolvedValue("main");
  focusWindow.mockReset().mockResolvedValue(undefined);
  cancelQuit.mockReset().mockResolvedValue(undefined);
  quitRequestReason.mockReset().mockResolvedValue("quit");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetQuitAcrossWindowsForTests();
});

describe("a window that does not lead the quit (#9150)", () => {
  beforeEach(() => useAppStore.setState({ windowLabel: "win-2" }));

  it("sends its losses to the lead instead of raising a dialog of its own", async () => {
    seedLiveTab("deploy", "s-w2");
    await handleAppQuitRequested();
    await settle();

    expect(useAppStore.getState().pendingWindowClose).toBeNull();
    expect(quitWindowPrompting).toHaveBeenCalled();
    expect(quitWindowReady).not.toHaveBeenCalled();
    const [message] = sent<QuitLossesMessage>(QUIT_LOSSES_EVENT);
    expect(message.lead).toBe("main");
    expect(message.from).toBe("win-2");
    expect(message.request.sessions.map((s) => s.title)).toEqual(["deploy"]);
  });

  it("agrees at once when it has nothing to lose", async () => {
    await handleAppQuitRequested();
    expect(quitWindowReady).toHaveBeenCalledOnce();
    expect(sent(QUIT_LOSSES_EVENT)).toHaveLength(0);
  });

  it("agrees when the user chose Quit in the lead's dialog", async () => {
    seedLiveTab("deploy", "s-w2");
    await handleAppQuitRequested();
    await handleQuitConfirmed({ labels: ["win-2"] });
    expect(quitWindowReady).toHaveBeenCalledOnce();
  });

  it("saves its editor for the lead with the editor's own save", async () => {
    const save = vi.fn(() => Promise.resolve({ saved: true as const }));
    const unregister = registerEditorSave("tab-2", save);
    const request: QuitSaveEditorMessage = { to: "win-2", from: "main", id: "x1", tabId: "tab-2" };
    await handleSaveEditorRequest(request);
    await settle();
    unregister();
    expect(save).toHaveBeenCalledOnce();
    expect(sent(QUIT_EDITOR_SAVED_EVENT)).toEqual([
      { to: "main", id: "x1", result: { saved: true } },
    ]);
  });

  describe("when the lead does not list its losses", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("asks in its own dialog, brought to the front", async () => {
      seedLiveTab("deploy", "s-w2");
      await handleAppQuitRequested();
      expect(useAppStore.getState().pendingWindowClose).toBeNull();

      await vi.advanceTimersByTimeAsync(QUIT_LEAD_LISTS_WITHIN_MS);
      expect(useAppStore.getState().pendingWindowClose?.mode).toBe("quit");
      expect(focusWindow).toHaveBeenCalledWith("win-2");
    });

    it("does not once the lead listed them", async () => {
      seedLiveTab("deploy", "s-w2");
      await handleAppQuitRequested();
      handleLossesListed({ to: "win-2" });
      await vi.advanceTimersByTimeAsync(QUIT_LEAD_LISTS_WITHIN_MS * 2);
      expect(useAppStore.getState().pendingWindowClose).toBeNull();
    });

    it("does not after the quit was cancelled", async () => {
      seedLiveTab("deploy", "s-w2");
      await handleAppQuitRequested();
      handleAppQuitCancelled();
      await vi.advanceTimersByTimeAsync(QUIT_LEAD_LISTS_WITHIN_MS * 2);
      expect(useAppStore.getState().pendingWindowClose).toBeNull();
      expect(quitWindowReady).not.toHaveBeenCalled();
    });
  });
});

describe("the window that leads the quit (#9150)", () => {
  it("shows one dialog that lists both windows' losses, grouped by window", async () => {
    seedLiveTab("build", "s-main");
    await handleAppQuitRequested();
    await handleLossesFromWindow(fromWindow2);
    renderDialog();

    expect(all("close-window-decision-dialog")).toHaveLength(1);
    expect(all("close-loss-heading").map((h) => h.textContent)).toEqual([
      "Main window (this window)",
      "Window 2",
    ]);
    const rows = all("close-loss-session-row").map((row) => row.textContent ?? "");
    expect(rows.some((row) => row.includes("build"))).toBe(true);
    expect(rows.some((row) => row.includes("deploy"))).toBe(true);
    // The red button counts every window's loss.
    expect(q("close-window-decision-end").textContent).toContain("end 2 sessions");
    expect(focusWindow).toHaveBeenCalledWith("main");
  });

  it("shows the dialog for another window's losses when it loses nothing itself", async () => {
    await handleAppQuitRequested();
    expect(quitWindowReady).toHaveBeenCalledOnce();
    await handleLossesFromWindow(fromWindow2);
    renderDialog();

    expect(q("close-window-decision-dialog")).not.toBeNull();
    expect(all("close-loss-heading").map((h) => h.textContent)).toEqual(["Window 2"]);
  });

  it("lists a window once when it sends again (Cmd+Q twice)", async () => {
    await handleLossesFromWindow(fromWindow2);
    await handleLossesFromWindow(fromWindow2);
    renderDialog();
    expect(all("close-window-decision-window")).toHaveLength(1);
    expect(all("close-window-decision-dialog")).toHaveLength(1);
  });

  it("ignores losses that arrive after the quit ended", async () => {
    quitLeadWindow.mockResolvedValue(null);
    await handleLossesFromWindow(fromWindow2);
    renderDialog();
    expect(q("close-window-decision-dialog")).toBeNull();
  });

  it("saves another window's editor there, and the saved row leaves", async () => {
    await handleLossesFromWindow(fromWindow2);
    renderDialog();
    expect(all("close-loss-editor-row")).toHaveLength(1);

    await act(async () => q("close-loss-save").click());
    await settle();
    const [request] = sent<QuitSaveEditorMessage>(QUIT_SAVE_EDITOR_EVENT);
    expect(request).toMatchObject({ to: "win-2", from: "main", tabId: "tab-2" });

    act(() => handleEditorSaved({ to: "main", id: request.id, result: { saved: true } }));
    await settle();
    expect(all("close-loss-editor-row")).toHaveLength(0);
  });

  it("keeps the row and says why when another window's save fails", async () => {
    await handleLossesFromWindow(fromWindow2);
    renderDialog();
    await act(async () => q("close-loss-save").click());
    await settle();
    const [request] = sent<QuitSaveEditorMessage>(QUIT_SAVE_EDITOR_EVENT);
    act(() =>
      handleEditorSaved({
        to: "main",
        id: request.id,
        result: { saved: false, reason: "Disk full" },
      })
    );
    await settle();
    expect(all("close-loss-editor-row")).toHaveLength(1);
    expect(q("close-loss-save-error").textContent).toContain("Disk full");
  });

  it("Quit discards and tells every listed window to agree", async () => {
    seedLiveTab("build", "s-main");
    await handleAppQuitRequested();
    await handleLossesFromWindow(fromWindow2);
    renderDialog();

    // With unsaved editors the red button is the discard; it needs a click.
    await act(async () => q("close-window-decision-end").click());
    await settle();
    expect(sent(QUIT_CONFIRMED_EVENT)).toEqual([{ labels: ["win-2"] }]);
    expect(quitWindowReady).toHaveBeenCalled();
    expect(q("close-window-decision-dialog")).toBeNull();
    expect(useAppStore.getState().quitWindowLosses).toEqual([]);
  });

  it("Cancel quit stops the quit everywhere and drops every window's losses", async () => {
    seedLiveTab("build", "s-main");
    await handleAppQuitRequested();
    await handleLossesFromWindow(fromWindow2);
    renderDialog();

    await act(async () => q("close-window-decision-cancel").click());
    await settle();
    expect(cancelQuit).toHaveBeenCalledOnce();
    expect(quitWindowReady).not.toHaveBeenCalled();
    expect(sent(QUIT_CONFIRMED_EVENT)).toHaveLength(0);
    expect(useAppStore.getState().quitWindowLosses).toEqual([]);
    expect(q("close-window-decision-dialog")).toBeNull();
  });
});

describe("a single window (#9150)", () => {
  it("asks as before: its own dialog, no window headings", async () => {
    seedLiveTab("build", "s-main");
    await handleAppQuitRequested();
    renderDialog();

    expect(q("close-window-decision-dialog")).not.toBeNull();
    expect(q("close-window-decision-windows")).toBeNull();
    expect(all("close-loss-heading")).toHaveLength(0);
    expect(q("close-loss-caption").textContent).toBe("If you quit:");
    expect(sent(QUIT_LOSSES_EVENT)).toHaveLength(0);
  });

  it("asks in its own dialog when no window leads", async () => {
    quitLeadWindow.mockResolvedValue(null);
    seedLiveTab("build", "s-main");
    await handleAppQuitRequested();
    expect(useAppStore.getState().pendingWindowClose?.mode).toBe("quit");
    expect(focusWindow).not.toHaveBeenCalled();
  });
});
