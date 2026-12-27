import { describe, it, expect, beforeEach, vi } from "vitest";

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

// Untyped mocks so their call signatures accept any args and resolve per-test.
const openWindow = vi.fn();
const sendHandoffToWindow = vi.fn();
const closeTerminal = vi.fn();
const detachPersistentTab = vi.fn();
const cancelConnecting = vi.fn();

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  openWindow: (...args: unknown[]) => openWindow(...args),
  sendHandoffToWindow: (...args: unknown[]) => sendHandoffToWindow(...args),
  closeTerminal: (...args: unknown[]) => closeTerminal(...args),
  detachPersistentTab: (...args: unknown[]) => detachPersistentTab(...args),
  cancelConnecting: (...args: unknown[]) => cancelConnecting(...args),
}));

const frontendError = vi.fn();
vi.mock("@/utils/frontendLog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/frontendLog")>();
  return { ...actual, frontendError: (...args: unknown[]) => frontendError(...args) };
});

import { useAppStore } from "./appStore";
import { setWorkflowRunViewForTest } from "./workflowRunBridge";
import { __emitSessionViewForTest } from "./sessionBridge";
import { initialReconnectState } from "@/utils/reconnectBackoff";
import { STARTING_CONNECT_SETTLE_MS } from "./slices/windowManagementSlice";
import type { WindowInfo } from "@/types/window";

/** Seed a live tab (with a backend session) and return its tab id. */
function seedLiveTab(opts: {
  title: string;
  connectionType: string;
  sessionId: string;
  persistentConnectionId?: string;
}): string {
  return useAppStore.getState().addTab(opts.title, opts.connectionType, undefined, {
    sessionId: opts.sessionId,
    ...(opts.persistentConnectionId ? { persistentConnectionId: opts.persistentConnectionId } : {}),
  });
}

const OTHERS: WindowInfo[] = [{ label: "win-1" }];

describe("appStore — closing a window with a recording (#5818)", () => {
  const store = () => useAppStore.getState();
  const AGENT = {
    title: "agent",
    connectionType: "remote-session",
    sessionId: "s1",
    persistentConnectionId: "p1",
  };
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    detachPersistentTab.mockReset().mockResolvedValue(undefined);
    seedLiveTab(AGENT);
  });

  it.each<[string, () => void]>([
    [
      "runs",
      () => {
        store().startRecording();
        store().recordInput(store().recording!.tabId, "ls\r");
      },
    ],
    [
      "waits to be saved",
      () => {
        store().startRecording();
        store().recordInput(store().recording!.tabId, "ls\r");
        store().stopRecording();
        store().setRecordingSaveOpen(false);
      },
    ],
  ])("asks first when one %s, on close and on quit", async (_name, arrange) => {
    arrange();
    expect(await store().prepareWindowClose(OTHERS)).toBe("prompt");
    expect(store().pendingWindowClose?.recording).toEqual({ tabTitle: "agent", keys: 1 });
    expect(detachPersistentTab).not.toHaveBeenCalled();
    store().setPendingWindowClose(null);
    expect(store().prepareAppQuit()).toBe("prompt");
    expect(store().pendingWindowClose).toMatchObject({
      mode: "quit",
      recording: { tabTitle: "agent", keys: 1 },
    });
    if (store().recording) store().stopRecording();
  });

  it.each<[string, () => void, object]>([
    [
      "step by step",
      () =>
        setWorkflowRunViewForTest({
          run: {
            runId: "r1",
            workflowId: "w",
            workflowName: "Deploy",
            tabId: "t",
            label: "prod-web",
            total: 2,
            completed: 0,
          },
          output: null,
        }),
      { key: "r1", name: "Deploy", tabTitle: "prod-web" },
    ],
    [
      "by typing keys",
      () =>
        useAppStore.setState({
          macroPlayback: {
            macroId: "m",
            macroName: "Login",
            tabId: "t",
            total: 2,
            played: 1,
          },
        }),
      { key: "t", name: "Login" },
    ],
  ])("asks first while an automation runs %s (#6026)", async (_how, arrange, run) => {
    arrange();
    expect(await store().prepareWindowClose(OTHERS)).toBe("prompt");
    expect(store().pendingWindowClose?.runs).toMatchObject([run]);
    store().setPendingWindowClose(null);
    expect(store().prepareAppQuit()).toBe("prompt");
    expect(store().pendingWindowClose).toMatchObject({ mode: "quit", runs: [run] });
    setWorkflowRunViewForTest({ run: null, output: null });
  });

  it("names every terminal an automation types into (#6026)", () => {
    useAppStore.setState({
      macroPlayback: {
        macroId: "m",
        macroName: "Login",
        tabId: "t",
        total: 2,
        played: 1,
        targetTabIds: ["t", "u"],
      },
    });
    expect(store().prepareAppQuit()).toBe("prompt");
    expect(store().pendingWindowClose?.runs?.map((r) => r.key)).toEqual(["t", "u"]);
  });

  it("says which run waits for the user", () => {
    setWorkflowRunViewForTest({
      run: {
        runId: "r1",
        workflowId: "w",
        workflowName: "Deploy",
        tabId: "t",
        total: 2,
        completed: 1,
      },
      output: null,
    });
    useAppStore.setState({ automationWaits: [{ runId: "r1" }] as never });
    expect(store().prepareAppQuit()).toBe("prompt");
    expect(store().pendingWindowClose?.runs).toMatchObject([{ key: "r1", waiting: true }]);
    setWorkflowRunViewForTest({ run: null, output: null });
  });

  it("asks first while the editor waits hidden for one, though nothing was typed", async () => {
    store().startRecording({ intoEditor: "Deploy" });
    expect(await store().prepareWindowClose(OTHERS)).toBe("prompt");
    store().stopRecording();
  });

  it("does not ask for one nothing was typed into", async () => {
    store().startRecording();
    expect(store().prepareAppQuit()).toBe("ready");
    expect(await store().prepareWindowClose(OTHERS)).toBe("proceed");
    store().stopRecording();
  });
});

describe("appStore — the last window and the services (#6028)", () => {
  const stats = { bytesSent: 0, bytesReceived: 0, activeConnections: 2, totalConnections: 2 };
  beforeEach(() => {
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      tunnels: [{ id: "t", name: "DB" } as never],
      tunnelStates: { t: { tunnelId: "t", status: "connected", stats } },
    });
  });

  it("asks when the last window closes on Windows and Linux, as quit does", async () => {
    // jsdom is neither a Mac nor Windows.
    expect(await useAppStore.getState().prepareWindowClose([])).toBe("prompt");
    expect(useAppStore.getState().pendingWindowClose?.services).toEqual([
      { key: "t", name: "DB", open: 2 },
    ]);
  });

  it("does not ask on a Mac, where termiHub stays in the Dock", async () => {
    const agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
    expect(await useAppStore.getState().prepareWindowClose([])).toBe("proceed");
    agent.mockRestore();
  });

  it("does not ask while another window stays, nor in a window that does not own them", async () => {
    expect(await useAppStore.getState().prepareWindowClose(OTHERS)).toBe("proceed");
    expect(useAppStore.getState().prepareAppQuit(false)).toBe("ready");
    expect(useAppStore.getState().prepareAppQuit()).toBe("prompt");
  });
});

describe("appStore — close-with-live-tabs decision (#1903)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    openWindow.mockReset().mockResolvedValue("win-9");
    sendHandoffToWindow.mockReset().mockResolvedValue(undefined);
    closeTerminal.mockReset().mockResolvedValue(undefined);
    detachPersistentTab.mockReset().mockResolvedValue(undefined);
    cancelConnecting.mockReset().mockResolvedValue(true);
    frontendError.mockReset();
  });

  describe("prepareWindowClose", () => {
    it("proceeds with no dialog when the window has no live sessions", async () => {
      const decision = await useAppStore.getState().prepareWindowClose(OTHERS);
      expect(decision).toBe("proceed");
      expect(useAppStore.getState().pendingWindowClose).toBeNull();
    });

    it("detaches silently (no dialog) when every session is persistent", async () => {
      seedLiveTab({
        title: "server-1",
        connectionType: "ssh",
        sessionId: "s1",
        persistentConnectionId: "conn-1",
      });

      const decision = await useAppStore.getState().prepareWindowClose(OTHERS);

      expect(decision).toBe("proceed");
      expect(useAppStore.getState().pendingWindowClose).toBeNull();
      // Persistent session detached (kept running), never terminated.
      expect(detachPersistentTab).toHaveBeenCalledWith("s1", expect.any(String));
      expect(closeTerminal).not.toHaveBeenCalled();
    });

    it("raises the decision dialog when a non-persistent session would be lost", async () => {
      seedLiveTab({
        title: "server-1",
        connectionType: "ssh",
        sessionId: "s1",
        persistentConnectionId: "conn-1",
      });
      seedLiveTab({ title: "build", connectionType: "local", sessionId: "s2" });

      const decision = await useAppStore.getState().prepareWindowClose(OTHERS);

      expect(decision).toBe("prompt");
      const pending = useAppStore.getState().pendingWindowClose;
      expect(pending).not.toBeNull();
      expect(pending?.otherWindows).toEqual(OTHERS);
      const outcomes = pending?.sessions.map((s) => `${s.sessionId}:${s.outcome}`);
      expect(outcomes).toContain("s1:detach");
      expect(outcomes).toContain("s2:terminate");
      // No side effects yet — the user has not decided.
      expect(detachPersistentTab).not.toHaveBeenCalled();
      expect(closeTerminal).not.toHaveBeenCalled();
    });
  });

  describe("prepareWindowClose — unsaved editors", () => {
    /** Seed an editor tab (no backend session) and optionally mark it dirty. */
    function seedEditorTab(
      title: string,
      contentType: "editor" | "connection-editor",
      dirty: boolean
    ) {
      const tabId = useAppStore.getState().addTab(title, "local", undefined, { contentType });
      if (dirty) useAppStore.getState().setEditorDirty(tabId, true);
      return tabId;
    }

    it("prompts for a window whose only content is a dirty file editor", async () => {
      const tabId = seedEditorTab("nginx.conf", "editor", true);

      const decision = await useAppStore.getState().prepareWindowClose(OTHERS);

      expect(decision).toBe("prompt");
      const pending = useAppStore.getState().pendingWindowClose;
      expect(pending?.sessions).toEqual([]);
      // No live buffer is registered for this bare editor tab, so it cannot move (#4412).
      expect(pending?.dirtyEditors).toEqual([{ tabId, title: "nginx.conf", movable: false }]);
    });

    it("prompts for a dirty connection editor", async () => {
      seedEditorTab("New Connection", "connection-editor", true);
      expect(await useAppStore.getState().prepareWindowClose(OTHERS)).toBe("prompt");
    });

    it("still closes straight away when the editors are clean", async () => {
      seedEditorTab("nginx.conf", "editor", false);
      expect(await useAppStore.getState().prepareWindowClose(OTHERS)).toBe("proceed");
      expect(useAppStore.getState().pendingWindowClose).toBeNull();
    });

    it("prompts before detaching persistent sessions when an editor is dirty", async () => {
      seedLiveTab({
        title: "server-1",
        connectionType: "ssh",
        sessionId: "s1",
        persistentConnectionId: "conn-1",
      });
      seedEditorTab("nginx.conf", "editor", true);

      const decision = await useAppStore.getState().prepareWindowClose(OTHERS);

      expect(decision).toBe("prompt");
      expect(useAppStore.getState().pendingWindowClose?.dirtyEditors).toHaveLength(1);
      // Nothing torn down until the user decides.
      expect(detachPersistentTab).not.toHaveBeenCalled();
    });
  });

  describe("endWindowSessions", () => {
    it("detaches persistent sessions and terminates non-persistent ones", async () => {
      seedLiveTab({
        title: "server-1",
        connectionType: "ssh",
        sessionId: "s1",
        persistentConnectionId: "conn-1",
      });
      seedLiveTab({ title: "build", connectionType: "local", sessionId: "s2" });

      await useAppStore.getState().endWindowSessions();

      expect(detachPersistentTab).toHaveBeenCalledWith("s1", expect.any(String));
      expect(closeTerminal).toHaveBeenCalledWith("s2");
    });

    it("surfaces a failed teardown to the LogViewer instead of swallowing it", async () => {
      seedLiveTab({ title: "build", connectionType: "local", sessionId: "s2" });
      // The backend close rejects — previously `.catch(() => {})` hid this, so a
      // leaked session vanished with no trace. It must now hit frontendError.
      closeTerminal.mockReset().mockRejectedValue(new Error("session still live"));

      await useAppStore.getState().endWindowSessions();

      expect(frontendError).toHaveBeenCalledWith(
        "workspace",
        expect.stringContaining("Failed to tear down session s2 on window close")
      );
    });
  });

  describe("a connection still starting (#5112)", () => {
    /** Seed a tab with no session yet whose create is in flight. */
    function seedStartingTab(title: string): string {
      const tabId = useAppStore.getState().addTab(title, "ssh", undefined, { sessionId: null });
      useAppStore.getState().setConnectStarting(tabId, `${tabId}:0`);
      return tabId;
    }

    it("prompts a window close and lists the tab as starting", async () => {
      const tabId = seedStartingTab("db-1");

      const decision = await useAppStore.getState().prepareWindowClose(OTHERS);

      expect(decision).toBe("prompt");
      const pending = useAppStore.getState().pendingWindowClose;
      expect(pending?.sessions).toEqual([
        expect.objectContaining({ tabId, sessionId: null, starting: true, outcome: "terminate" }),
      ]);
      // Listed once, as a session, not again as an other tab.
      expect(pending?.otherTabs ?? []).toEqual([]);
    });

    it("prompts an app quit and lists the tab as starting", () => {
      const tabId = seedStartingTab("db-1");

      expect(useAppStore.getState().prepareAppQuit()).toBe("prompt");

      const pending = useAppStore.getState().pendingWindowClose;
      expect(pending?.mode).toBe("quit");
      expect(pending?.sessions).toEqual([
        expect.objectContaining({ tabId, starting: true, outcome: "terminate" }),
      ]);
    });

    // #9636: the create returned and the tab left `startingConnects` with its
    // `sessionId`, but the `session.connected` intent is still on its way, so
    // the projected lifecycle reads `connecting`. The quit and the close list
    // the session and end it.
    it("lists a created session whose connected fold has not arrived yet (#9636)", async () => {
      const tabId = seedStartingTab("db-1");
      useAppStore.getState().setConnectStarting(tabId, null);
      useAppStore.getState().setTabSessionId(tabId, "s-new");
      __emitSessionViewForTest(
        { sessions: { [tabId]: { status: "connecting", reconnect: initialReconnectState } } },
        1
      );
      try {
        expect(useAppStore.getState().prepareAppQuit()).toBe("prompt");
        expect(useAppStore.getState().pendingWindowClose?.sessions).toEqual([
          expect.objectContaining({ tabId, sessionId: "s-new", outcome: "terminate" }),
        ]);

        useAppStore.getState().setPendingWindowClose(null);
        expect(await useAppStore.getState().prepareWindowClose(OTHERS)).toBe("prompt");
        expect(useAppStore.getState().pendingWindowClose?.sessions).toEqual([
          expect.objectContaining({ tabId, sessionId: "s-new", outcome: "terminate" }),
        ]);

        await useAppStore.getState().endWindowSessions();
        expect(closeTerminal).toHaveBeenCalledWith("s-new");
      } finally {
        __emitSessionViewForTest({ sessions: {} }, 2);
      }
    });

    it("still lets a quit and a close through for a tab with no connection", async () => {
      useAppStore.getState().addTab("idle", "ssh", undefined, { sessionId: null });

      expect(useAppStore.getState().prepareAppQuit()).toBe("ready");
      expect(await useAppStore.getState().prepareWindowClose(OTHERS)).toBe("proceed");
    });

    it("cancels the starting connect and waits for it to settle when ending", async () => {
      const tabId = seedStartingTab("db-1");
      seedLiveTab({ title: "build", connectionType: "local", sessionId: "s2" });
      setTimeout(() => useAppStore.getState().setConnectStarting(tabId, null), 120);

      let done = false;
      const ending = useAppStore
        .getState()
        .endWindowSessions()
        .then(() => {
          done = true;
        });
      expect(useAppStore.getState().windowSessionsEnding).toBe(true);
      expect(cancelConnecting).toHaveBeenCalledWith(`${tabId}:0`);
      expect(closeTerminal).toHaveBeenCalledWith("s2");

      await new Promise((r) => setTimeout(r, 60));
      expect(done).toBe(false);
      await ending;
      expect(useAppStore.getState().startingConnects).toEqual({});
    });

    it("stops waiting for a starting connect after the settle bound", async () => {
      vi.useFakeTimers();
      try {
        seedStartingTab("db-1");
        let done = false;
        const ending = useAppStore
          .getState()
          .endStartingConnects()
          .then(() => {
            done = true;
          });
        await vi.advanceTimersByTimeAsync(STARTING_CONNECT_SETTLE_MS - 100);
        expect(done).toBe(false);
        await vi.advanceTimersByTimeAsync(200);
        await ending;
        expect(done).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("moveWindowSessionsToWindow", () => {
    it("hands every live session off to an existing window and marks them moving", async () => {
      seedLiveTab({ title: "server-1", connectionType: "ssh", sessionId: "s1" });
      seedLiveTab({ title: "build", connectionType: "local", sessionId: "s2" });

      await useAppStore.getState().moveWindowSessionsToWindow({ kind: "existing", label: "win-1" });

      expect(sendHandoffToWindow).toHaveBeenCalledTimes(2);
      const targets = sendHandoffToWindow.mock.calls.map((c) => c[0]);
      expect(targets).toEqual(["win-1", "win-1"]);
      // Both sessions are flagged moving so the source Terminals do not tear
      // them down on unmount.
      expect(useAppStore.getState().movingSessionIds).toEqual(expect.arrayContaining(["s1", "s2"]));
      expect(openWindow).not.toHaveBeenCalled();
    });

    it("creates a new window seeded with the first tab when target is new", async () => {
      seedLiveTab({ title: "server-1", connectionType: "ssh", sessionId: "s1" });
      seedLiveTab({ title: "build", connectionType: "local", sessionId: "s2" });

      await useAppStore.getState().moveWindowSessionsToWindow({ kind: "new" });

      expect(openWindow).toHaveBeenCalledTimes(1);
      // First tab seeds the new window; the remaining tab is queued to it.
      expect(sendHandoffToWindow).toHaveBeenCalledTimes(1);
      expect(sendHandoffToWindow.mock.calls[0][0]).toBe("win-9");
    });
  });
});
