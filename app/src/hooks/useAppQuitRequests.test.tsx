import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { debounceWrite } from "@/utils/debouncedWrites";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

const quitWindowReady = vi.fn();
const quitWindowPrompting = vi.fn();
const quitWindowListening = vi.fn();
const cancelQuit = vi.fn();
const quitRequestReason = vi.fn();
const closeTerminal = vi.fn();
const detachPersistentTab = vi.fn();

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  quitWindowReady: (...args: unknown[]) => quitWindowReady(...args),
  quitWindowPrompting: (...args: unknown[]) => quitWindowPrompting(...args),
  quitWindowListening: (...args: unknown[]) => quitWindowListening(...args),
  cancelQuit: (...args: unknown[]) => cancelQuit(...args),
  quitRequestReason: (...args: unknown[]) => quitRequestReason(...args),
  closeTerminal: (...args: unknown[]) => closeTerminal(...args),
  detachPersistentTab: (...args: unknown[]) => detachPersistentTab(...args),
}));

const destroy = vi.fn(() => Promise.resolve());
const windowLabel = { value: "main" };
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ destroy, label: windowLabel.value }),
}));

import { listen } from "@tauri-apps/api/event";
import { useAppStore } from "@/store/appStore";
import { CloseWindowDecisionDialog } from "@/components/Terminal/CloseWindowDecisionDialog";
import {
  APP_QUIT_REQUESTED_EVENT,
  QUIT_FLUSH_ACK_AFTER_MS,
  QUIT_FLUSH_GIVE_UP_AFTER_MS,
  handleAppQuitCancelled,
  handleAppQuitRequested,
  useAppQuitRequests,
} from "./useAppQuitRequests";

function seedLiveTab(sessionId: string, persistentConnectionId?: string): string {
  return useAppStore.getState().addTab("build", "local", undefined, {
    sessionId,
    ...(persistentConnectionId ? { persistentConnectionId } : {}),
  });
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

let container: HTMLDivElement;
let root: Root;

function renderDialog() {
  act(() => root.render(<CloseWindowDecisionDialog />));
}

describe("app quit request (#4296)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    quitWindowReady.mockReset().mockResolvedValue(undefined);
    quitWindowPrompting.mockReset().mockResolvedValue(undefined);
    quitWindowListening.mockReset().mockResolvedValue(false);
    cancelQuit.mockReset().mockResolvedValue(undefined);
    quitRequestReason.mockReset().mockResolvedValue("quit");
    closeTerminal.mockReset().mockResolvedValue(undefined);
    detachPersistentTab.mockReset().mockResolvedValue(undefined);
    destroy.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("writes what waits to be written before it answers (#6094)", async () => {
    const write = vi.fn();
    debounceWrite("test-write", 60_000, write);
    await handleAppQuitRequested();
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.invocationCallOrder[0]).toBeLessThan(
      quitWindowReady.mock.invocationCallOrder[0]
    );
  });

  describe("slow pre-quit writes (#7304)", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("acknowledges the quit while a write is slow, then answers", async () => {
      let finishWrite!: () => void;
      debounceWrite(
        "slow-write",
        60_000,
        () => new Promise<void>((resolve) => (finishWrite = resolve))
      );
      const answered = handleAppQuitRequested();

      // Still writing after the backend's patience would start to run out:
      // the window says it is on it, and has not answered yet.
      await vi.advanceTimersByTimeAsync(QUIT_FLUSH_ACK_AFTER_MS);
      expect(quitWindowPrompting).toHaveBeenCalledTimes(1);
      expect(quitWindowReady).not.toHaveBeenCalled();

      // Well past the backend's 5 s: the window is still being waited for.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(quitWindowReady).not.toHaveBeenCalled();

      finishWrite();
      await answered;
      expect(quitWindowReady).toHaveBeenCalledTimes(1);
    });

    it("still asks the user when a write fails", async () => {
      debounceWrite("failing-write", 60_000, () => Promise.reject(new Error("disk full")));
      seedLiveTab("s1");
      await handleAppQuitRequested();
      expect(quitWindowPrompting).toHaveBeenCalledTimes(1);
      expect(useAppStore.getState().pendingWindowClose?.mode).toBe("quit");
    });

    it("gives up on a write that never ends, so the quit cannot hang", async () => {
      debounceWrite("stuck-write", 60_000, () => new Promise<void>(() => {}));
      const answered = handleAppQuitRequested();
      await vi.advanceTimersByTimeAsync(QUIT_FLUSH_GIVE_UP_AFTER_MS);
      await answered;
      expect(quitWindowReady).toHaveBeenCalledTimes(1);
    });
  });

  it("confirms the quit at once when nothing would be lost", async () => {
    await handleAppQuitRequested();

    expect(quitWindowReady).toHaveBeenCalledTimes(1);
    expect(quitWindowPrompting).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWindowClose).toBeNull();
  });

  it("asks about services with open connections, in the main window only (#6028)", async () => {
    const stats = { bytesSent: 0, bytesReceived: 0, activeConnections: 1, totalConnections: 1 };
    useAppStore.setState({
      embeddedServers: [{ id: "s", name: "Docs" } as never],
      embeddedServerStates: { s: { serverId: "s", status: "running", stats } },
    });
    windowLabel.value = "win-2";
    await handleAppQuitRequested();
    expect(quitWindowReady).toHaveBeenCalledTimes(1);
    windowLabel.value = "main";
    await handleAppQuitRequested();
    expect(quitWindowPrompting).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().pendingWindowClose?.services).toEqual([
      { key: "s", name: "Docs", open: 1 },
    ]);
    // Nothing open: it quits without asking.
    useAppStore.setState({
      pendingWindowClose: null,
      embeddedServerStates: {
        s: { serverId: "s", status: "running", stats: { ...stats, activeConnections: 0 } },
      },
    });
    await handleAppQuitRequested();
    expect(quitWindowReady).toHaveBeenCalledTimes(2);
  });

  it("confirms without detaching when every session is persistent", async () => {
    seedLiveTab("s1", "conn-1");

    await handleAppQuitRequested();

    expect(quitWindowReady).toHaveBeenCalledTimes(1);
    expect(detachPersistentTab).not.toHaveBeenCalled();
  });

  it("opens the decision dialog for a live non-persistent session and confirms back", async () => {
    seedLiveTab("s1");
    renderDialog();

    await act(async () => {
      await handleAppQuitRequested();
    });

    expect(quitWindowPrompting).toHaveBeenCalledTimes(1);
    expect(quitWindowReady).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWindowClose?.mode).toBe("quit");
    expect(q("close-window-decision-dialog")).not.toBeNull();
    // A quit has no other window to move tabs into.
    expect(q("close-window-decision-move")).toBeNull();

    await act(async () => {
      q("close-window-decision-end").click();
    });

    expect(quitWindowReady).toHaveBeenCalledTimes(1);
    // The backend exits the whole app; the window is not destroyed on its own.
    expect(destroy).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWindowClose).toBeNull();
  });

  describe("a restart termiHub starts asks the same question (#8569)", () => {
    it("shows the close decision worded for Restart to update, and Cancel keeps everything", async () => {
      quitRequestReason.mockResolvedValue("restartToUpdate");
      seedLiveTab("s1");
      renderDialog();

      await act(async () => {
        await handleAppQuitRequested();
      });

      expect(quitWindowPrompting).toHaveBeenCalledTimes(1);
      expect(quitWindowReady).not.toHaveBeenCalled();
      expect(useAppStore.getState().pendingWindowClose?.mode).toBe("restartToUpdate");
      expect(q("close-window-decision-dialog").textContent).toContain(
        "Restart termiHub to update?"
      );
      expect(q("close-window-decision-end").textContent).toContain(
        "Restart and update, end 1 session"
      );
      expect(q("close-window-decision-move")).toBeNull();

      await act(async () => {
        q("close-window-decision-cancel").click();
      });

      // Cancel calls the restart off in every window; nothing is ended here.
      expect(cancelQuit).toHaveBeenCalledTimes(1);
      expect(quitWindowReady).not.toHaveBeenCalled();
      expect(closeTerminal).not.toHaveBeenCalled();
      expect(useAppStore.getState().pendingWindowClose).toBeNull();
    });

    it("agrees to Restore and restart in the dialog without ending the sessions itself", async () => {
      quitRequestReason.mockResolvedValue("restoreAndRestart");
      const tabId = useAppStore
        .getState()
        .addTab("nginx.conf", "local", undefined, { contentType: "editor" });
      useAppStore.getState().setEditorDirty(tabId, true);
      renderDialog();

      await act(async () => {
        await handleAppQuitRequested();
      });

      expect(q("close-window-decision-dialog").textContent).toContain(
        "Restore and restart termiHub?"
      );
      // Beside "Save all and restart" the red button leads with the plain verb (#9151).
      expect(q("close-window-decision-end").textContent).toContain("Restart and discard 1 editor");
      expect(q("close-window-decision-save-all").textContent).toBe("Save all and restart");
      await act(async () => {
        q("close-window-decision-end").click();
      });
      expect(quitWindowReady).toHaveBeenCalledTimes(1);
      expect(destroy).not.toHaveBeenCalled();
    });

    it("agrees at once when only background sessions are open", async () => {
      quitRequestReason.mockResolvedValue("restartToUpdate");
      seedLiveTab("s1", "pc-1");

      await handleAppQuitRequested();

      expect(quitWindowReady).toHaveBeenCalledTimes(1);
      expect(quitWindowPrompting).not.toHaveBeenCalled();
      expect(useAppStore.getState().pendingWindowClose).toBeNull();
    });

    it("answers as a quit when the reason cannot be read", async () => {
      quitRequestReason.mockRejectedValue(new Error("gone"));
      seedLiveTab("s1");

      await handleAppQuitRequested();

      expect(useAppStore.getState().pendingWindowClose?.mode).toBe("quit");
    });
  });

  it("prompts for an unsaved editor", async () => {
    const tabId = useAppStore
      .getState()
      .addTab("nginx.conf", "local", undefined, { contentType: "editor" });
    useAppStore.getState().setEditorDirty(tabId, true);

    await handleAppQuitRequested();

    expect(quitWindowPrompting).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().pendingWindowClose?.dirtyEditors).toEqual([
      { tabId, title: "nginx.conf", movable: false },
    ]);
  });

  it("does not raise a second prompt for a repeated quit request", async () => {
    seedLiveTab("s1");
    await handleAppQuitRequested();
    const first = useAppStore.getState().pendingWindowClose;

    await handleAppQuitRequested();

    expect(useAppStore.getState().pendingWindowClose).toBe(first);
    expect(quitWindowReady).not.toHaveBeenCalled();
  });

  it("cancelling the dialog cancels the quit in the backend", async () => {
    seedLiveTab("s1");
    renderDialog();
    await act(async () => {
      await handleAppQuitRequested();
    });

    await act(async () => {
      q("close-window-decision-cancel").click();
    });

    expect(cancelQuit).toHaveBeenCalledTimes(1);
    expect(quitWindowReady).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWindowClose).toBeNull();
  });

  it("a quit cancelled elsewhere closes this window's quit dialog only", async () => {
    seedLiveTab("s1");
    await handleAppQuitRequested();

    handleAppQuitCancelled();
    expect(useAppStore.getState().pendingWindowClose).toBeNull();

    // A plain window-close dialog is left alone.
    useAppStore.getState().setPendingWindowClose({ sessions: [], otherWindows: [] });
    handleAppQuitCancelled();
    expect(useAppStore.getState().pendingWindowClose).not.toBeNull();
  });

  describe("a window that was still loading when the quit began (#5106)", () => {
    function QuitListener() {
      useAppQuitRequests();
      return null;
    }

    /** Hold the quit-request listener's registration until `register()`. */
    function deferQuitListener() {
      let register = () => {};
      vi.mocked(listen).mockImplementation((event) => {
        if (event !== APP_QUIT_REQUESTED_EVENT) return Promise.resolve(() => {});
        return new Promise((resolve) => {
          register = () => resolve(() => {});
        });
      });
      return () => register();
    }

    afterEach(() => {
      vi.mocked(listen).mockImplementation(() => Promise.resolve(() => {}));
    });

    it("answers a quit that was requested before its listener existed", async () => {
      seedLiveTab("s1");
      const register = deferQuitListener();
      quitWindowListening.mockResolvedValue(true);

      await act(async () => root.render(<QuitListener />));
      // Not registered yet: the backend cannot have been told it listens.
      expect(quitWindowListening).not.toHaveBeenCalled();

      await act(async () => register());

      expect(quitWindowListening).toHaveBeenCalledTimes(1);
      expect(quitWindowPrompting).toHaveBeenCalledTimes(1);
      expect(useAppStore.getState().pendingWindowClose?.mode).toBe("quit");
    });

    it("does nothing more when no quit is waiting on it", async () => {
      seedLiveTab("s1");
      await act(async () => root.render(<QuitListener />));

      expect(quitWindowListening).toHaveBeenCalledTimes(1);
      expect(quitWindowPrompting).not.toHaveBeenCalled();
      expect(quitWindowReady).not.toHaveBeenCalled();
      expect(useAppStore.getState().pendingWindowClose).toBeNull();
    });

    it("skips the catch-up when it unmounted before the listener registered", async () => {
      const register = deferQuitListener();
      quitWindowListening.mockResolvedValue(true);

      await act(async () => root.render(<QuitListener />));
      act(() => root.render(<></>));
      await act(async () => register());

      expect(quitWindowListening).not.toHaveBeenCalled();
      expect(quitWindowReady).not.toHaveBeenCalled();
    });
  });
});
