/**
 * The one close-tab decision every single-tab close path shares (#5189).
 *
 * Each case runs for both triggers — the pointer (tab X, middle-click, context
 * menu) and the close-tab shortcut — so the same tab gets the same dialog (or
 * none) and the same Reopen toast whatever closed it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import { ensureSessionSubscribed } from "@/store/sessionBridge";
import type { TerminalTab } from "@/types/terminal";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import {
  connecting,
  disconnected,
  evicted,
  flushSessionRegion,
  idleReconnect,
  reconnecting,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import {
  registerCommandMarkTracker,
  type CommandActivity,
  type CommandMarkTracker,
} from "@/services/commandMarks";
import { continueTabClose, requestTabClose, type TabCloseTrigger } from "./tabCloseFlow";
import { setWorkflowRunViewForTest } from "@/store/workflowRunBridge";

const toastInfo = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: { ...actual.toast, info: (m: string, o?: unknown) => toastInfo(m, o) },
  };
});

const PANEL = "panel-1";
const TRIGGERS: TabCloseTrigger[] = ["pointer", "shortcut"];

setupSettingsRegion();
const harness = installSessionLifecycleHarness();

let closeTab: ReturnType<typeof vi.fn<(tabId: string, panelId: string) => void>>;

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  closeTab = vi.fn<(tabId: string, panelId: string) => void>();
  useAppStore.setState({ closeTab });
  toastInfo.mockClear();
});

function terminal(id: string, extra: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `term-${id}`,
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: { host: "prod" } },
    panelId: PANEL,
    isActive: true,
    ...extra,
  };
}

function settingsTab(): TerminalTab {
  return { ...terminal("settings"), title: "Settings", contentType: "settings" };
}

function pending() {
  const s = useAppStore.getState();
  return {
    session: s.pendingSessionCloseConfirm,
    shortcut: s.pendingShortcutCloseConfirm,
  };
}

/** The Reopen action label of the last undo toast, if any. */
function lastToastAction(): string | undefined {
  const opts = toastInfo.mock.calls[toastInfo.mock.calls.length - 1]?.[1] as
    | { action?: { label: string } }
    | undefined;
  return opts?.action?.label;
}

describe.each(TRIGGERS)("close decision — %s trigger", (trigger) => {
  it("a live session asks the live-session confirm with Reopen captured", () => {
    requestTabClose(terminal("live"), PANEL, trigger);
    expect(closeTab).not.toHaveBeenCalled();
    const req = pending().session;
    expect(req).toMatchObject({ kind: "tab", tabId: "live", panelId: PANEL });
    expect(req?.kind === "tab" && req.reopen?.connectionType).toBe("ssh");
    // The request records its trigger, so "Don't ask again" narrows only it.
    expect(req?.kind === "tab" && req.trigger).toBe(trigger);
    expect(pending().shortcut).toBeNull();
  });

  it("an exited session closes at once with a Reopen toast", async () => {
    void ensureSessionSubscribed();
    harness.transport.setSession("dead", disconnected());
    await flushSessionRegion();
    requestTabClose(terminal("dead"), PANEL, trigger);
    expect(closeTab).toHaveBeenCalledWith("dead", PANEL);
    expect(pending().session).toBeNull();
    expect(lastToastAction()).toBe("Reopen");
  });

  it("the Reopen toast is not dismissed by a dialog opening (#5914)", () => {
    useAppStore.setState({ terminalSpawnErrors: { failed: "boom" } });
    requestTabClose(terminal("failed"), PANEL, trigger);
    const opts = toastInfo.mock.calls[toastInfo.mock.calls.length - 1]?.[1] as
      | { dismissOnModal?: boolean }
      | undefined;
    // A dialog only hides it until it closes, so the undo is never lost.
    expect(opts?.dismissOnModal).toBeUndefined();
  });

  it("a terminal that failed to spawn closes at once with a Reopen toast", () => {
    useAppStore.setState({ terminalSpawnErrors: { failed: "boom" } });
    requestTabClose(terminal("failed"), PANEL, trigger);
    expect(closeTab).toHaveBeenCalledWith("failed", PANEL);
    expect(pending().session).toBeNull();
    expect(lastToastAction()).toBe("Reopen");
  });

  it("a clean settings tab closes at once without a prompt", () => {
    requestTabClose(settingsTab(), PANEL, trigger);
    expect(closeTab).toHaveBeenCalledWith("settings", PANEL);
    expect(pending()).toEqual({ session: null, shortcut: null });
    // Settings can be opened again, so its close offers Reopen (#9149).
    expect(toastInfo).toHaveBeenCalledWith("Closed “Settings”", expect.anything());
  });

  it("a background session's tab closes at once with no dialog (#10158)", () => {
    requestTabClose(terminal("bg", { persistentConnectionId: "pc-1" }), PANEL, trigger);
    expect(closeTab).toHaveBeenCalledWith("bg", PANEL);
    expect(pending().session).toBeNull();
  });

  it("a background session's close names where it keeps running, with Reattach (#10158)", () => {
    requestTabClose(terminal("bg", { persistentConnectionId: "pc-1" }), PANEL, trigger);
    const [message, opts] = toastInfo.mock.calls[toastInfo.mock.calls.length - 1] as [
      string,
      { action?: { label: string }; link?: { label: string } },
    ];
    expect(message).toBe("“term-bg” keeps running in the background");
    expect(opts.action?.label).toBe("Reattach");
    expect(opts.link?.label).toBe("Show in sidebar");
  });

  it("a background session's tab asks in the shared close dialog once opted in (#10158)", () => {
    seedSettings({ confirmCloseBackgroundTab: true });
    requestTabClose(terminal("bg", { persistentConnectionId: "pc-1" }), PANEL, trigger);
    expect(closeTab).not.toHaveBeenCalled();
    expect(pending().session).toMatchObject({
      kind: "tab",
      tabId: "bg",
      panelId: PANEL,
      keeps: "background",
      trigger,
    });
    const req = pending().session;
    expect(req?.kind === "tab" && req.reopen?.background).toEqual({ connectionId: "pc-1" });
  });

  it("a dirty self-prompting editor defers to its own unsaved prompt", () => {
    useAppStore.setState({ editorDirtyTabs: { settings: true } });
    expect(requestTabClose(settingsTab(), PANEL, trigger)).toBe("handled");
    expect(useAppStore.getState().pendingCloseRequest).toEqual({
      tabId: "settings",
      panelId: PANEL,
    });
    expect(closeTab).not.toHaveBeenCalled();
  });

  it("a dirty tab without its own prompt asks the caller for the generic prompt", () => {
    useAppStore.setState({ editorDirtyTabs: { live: true } });
    expect(requestTabClose(terminal("live"), PANEL, trigger)).toBe("generic-prompt");
    expect(closeTab).not.toHaveBeenCalled();
    expect(pending().session).toBeNull();
  });
});

describe("per-trigger close choice (#5844)", () => {
  it("'only for keyboard shortcuts' silences the pointer, not the shortcut", () => {
    seedSettings({ closeLiveSessionConfirm: "shortcut" });
    continueTabClose(terminal("a"), PANEL, "pointer");
    expect(closeTab).toHaveBeenCalledWith("a", PANEL);
    expect(lastToastAction()).toBe("Reopen");

    continueTabClose(terminal("b"), PANEL, "shortcut");
    expect(pending().session).toMatchObject({ tabId: "b" });
  });

  it("'only for mouse closes' silences the shortcut, not the pointer", () => {
    seedSettings({ closeLiveSessionConfirm: "pointer" });
    continueTabClose(terminal("a"), PANEL, "shortcut");
    expect(closeTab).toHaveBeenCalledWith("a", PANEL);
    expect(lastToastAction()).toBe("Reopen");

    continueTabClose(terminal("c"), PANEL, "pointer");
    expect(pending().session).toMatchObject({ tabId: "c" });
  });

  it("'never' closes live sessions at once for both triggers", () => {
    seedSettings({ closeLiveSessionConfirm: "never" });
    continueTabClose(terminal("a"), PANEL, "shortcut");
    continueTabClose(terminal("b"), PANEL, "pointer");
    expect(closeTab).toHaveBeenCalledWith("a", PANEL);
    expect(closeTab).toHaveBeenCalledWith("b", PANEL);
    expect(pending().session).toBeNull();
  });

  it("the background-session confirm follows only its own setting, whatever the trigger", () => {
    // The live-session choice does not gate it: the close ends nothing.
    seedSettings({ closeLiveSessionConfirm: "never", confirmCloseBackgroundTab: true });
    continueTabClose(terminal("bg", { persistentConnectionId: "pc" }), PANEL, "shortcut");
    expect(closeTab).not.toHaveBeenCalled();
    expect(pending().session).toMatchObject({ tabId: "bg", keeps: "background" });
  });
});

describe("'only when a program is running' (#6751)", () => {
  const unregister: Array<() => void> = [];
  function shellReports(tabId: string, activity: CommandActivity) {
    const tracker = { commandActivity: () => activity } as unknown as CommandMarkTracker;
    unregister.push(registerCommandMarkTracker(tabId, tracker));
  }
  afterEach(() => {
    while (unregister.length > 0) unregister.pop()?.();
  });

  it.each(TRIGGERS)("an idle prompt closes at once with Reopen (%s)", (trigger) => {
    seedSettings({ closeLiveSessionConfirm: "running" });
    shellReports("idle", { state: "idle" });
    continueTabClose(terminal("idle"), PANEL, trigger);
    expect(closeTab).toHaveBeenCalledWith("idle", PANEL);
    expect(pending().session).toBeNull();
    expect(lastToastAction()).toBe("Reopen");
  });

  it.each(TRIGGERS)("a running program asks and names it (%s)", (trigger) => {
    seedSettings({ closeLiveSessionConfirm: "running" });
    shellReports("build", { state: "running", command: "make" });
    continueTabClose(terminal("build"), PANEL, trigger);
    expect(closeTab).not.toHaveBeenCalled();
    expect(pending().session).toMatchObject({ tabId: "build", running: { program: "make" } });
  });

  it("a shell that does not report what runs still asks (safe default)", () => {
    seedSettings({ closeLiveSessionConfirm: "running" });
    shellReports("plain", { state: "unknown" });
    continueTabClose(terminal("plain"), PANEL, "pointer");
    expect(closeTab).not.toHaveBeenCalled();
    expect(pending().session).toMatchObject({ tabId: "plain" });
    expect(pending().session).not.toHaveProperty("running");
  });

  it("a tab without a mounted terminal still asks", () => {
    seedSettings({ closeLiveSessionConfirm: "running" });
    continueTabClose(terminal("unmounted"), PANEL, "pointer");
    expect(pending().session).toMatchObject({ tabId: "unmounted" });
  });

  it("'always' still asks for an idle prompt", () => {
    seedSettings({ closeLiveSessionConfirm: "always" });
    shellReports("idle", { state: "idle" });
    continueTabClose(terminal("idle"), PANEL, "pointer");
    expect(pending().session).toMatchObject({ tabId: "idle" });
  });
});

describe("connecting and reconnecting tabs (#8643)", () => {
  const unregister: Array<() => void> = [];
  function shellRan(tabId: string, command: string) {
    const tracker = {
      commandActivity: () => ({ state: "running", command }),
    } as unknown as CommandMarkTracker;
    unregister.push(registerCommandMarkTracker(tabId, tracker));
  }
  afterEach(() => {
    while (unregister.length > 0) unregister.pop()?.();
  });
  const agentTerminal = (id: string) =>
    terminal(id, {
      connectionType: "remote-session",
      config: { type: "remote-session", config: { agentId: "a1", sessionType: "shell" } },
    });

  it.each(TRIGGERS)(
    "a reconnecting SSH tab closes at once with Reopen, ignoring a program from before the drop (%s)",
    async (trigger) => {
      void ensureSessionSubscribed();
      harness.transport.setSession(
        "drop",
        reconnecting({ phase: "waiting", attempt: 1, delayMs: 30_000 })
      );
      await flushSessionRegion();
      shellRan("drop", "tail");
      requestTabClose(terminal("drop"), PANEL, trigger);
      expect(closeTab).toHaveBeenCalledWith("drop", PANEL);
      expect(pending().session).toBeNull();
      expect(lastToastAction()).toBe("Reopen");
    }
  );

  it.each(TRIGGERS)("a tab still connecting closes at once (%s)", async (trigger) => {
    void ensureSessionSubscribed();
    harness.transport.setSession("dial", connecting());
    await flushSessionRegion();
    requestTabClose(terminal("dial", { sessionId: null }), PANEL, trigger);
    expect(closeTab).toHaveBeenCalledWith("dial", PANEL);
    expect(pending().session).toBeNull();
  });

  it.each(TRIGGERS)(
    "a connect starting here closes at once, even with an earlier session's id (%s)",
    async (trigger) => {
      useAppStore.getState().setConnectStarting("dial", "c-1");
      void ensureSessionSubscribed();
      harness.transport.setSession("dial", connecting());
      await flushSessionRegion();
      requestTabClose(terminal("dial"), PANEL, trigger);
      expect(closeTab).toHaveBeenCalledWith("dial", PANEL);
      expect(pending().session).toBeNull();
    }
  );

  // #9640: `create_connection` returned, the tab left `startingConnects` with
  // its `sessionId`, but the `session.connected` fold has not reached the
  // projected view, which still reads `connecting`. Closing ends the session.
  it.each(TRIGGERS)(
    "a created session that still reads connecting asks, ignoring its marks (%s)",
    async (trigger) => {
      void ensureSessionSubscribed();
      harness.transport.setSession("made", connecting());
      await flushSessionRegion();
      shellRan("made", "tail");
      requestTabClose(terminal("made"), PANEL, trigger);
      expect(closeTab).not.toHaveBeenCalled();
      const req = pending().session;
      expect(req).toMatchObject({ kind: "tab", tabId: "made", panelId: PANEL, trigger });
      expect(req).not.toHaveProperty("running");
      expect(req).not.toHaveProperty("agentReconnecting");
    }
  );

  it("a created session asks even under 'only when a program is running' (#9640)", async () => {
    seedSettings({ closeLiveSessionConfirm: "running" });
    void ensureSessionSubscribed();
    harness.transport.setSession("made", connecting());
    await flushSessionRegion();
    continueTabClose(terminal("made"), PANEL, "pointer");
    expect(closeTab).not.toHaveBeenCalled();
    expect(pending().session).toMatchObject({ kind: "tab", tabId: "made" });
  });

  it.each(TRIGGERS)(
    "a reconnecting agent tab asks with the agent wording, not the stale program (%s)",
    async (trigger) => {
      void ensureSessionSubscribed();
      harness.transport.setSession("agent", reconnecting(idleReconnect(), "transport broke"));
      await flushSessionRegion();
      shellRan("agent", "tail");
      requestTabClose(agentTerminal("agent"), PANEL, trigger);
      expect(closeTab).not.toHaveBeenCalled();
      const req = pending().session;
      expect(req).toMatchObject({ kind: "tab", tabId: "agent", agentReconnecting: true });
      expect(req).not.toHaveProperty("running");
    }
  );

  it("a reconnecting agent tab asks even under 'only when a program is running'", async () => {
    seedSettings({ closeLiveSessionConfirm: "running" });
    void ensureSessionSubscribed();
    harness.transport.setSession("agent", reconnecting(idleReconnect()));
    await flushSessionRegion();
    continueTabClose(agentTerminal("agent"), PANEL, "pointer");
    expect(pending().session).toMatchObject({ tabId: "agent", agentReconnecting: true });
  });
});

describe("taken-over tabs end nothing (#9027)", () => {
  it.each(TRIGGERS)(
    "a tab another termiHub took over closes without the live-session warning (%s)",
    async (trigger) => {
      void ensureSessionSubscribed();
      harness.transport.setSession("desk", evicted());
      await flushSessionRegion();
      requestTabClose(terminal("desk"), PANEL, trigger);
      expect(closeTab).toHaveBeenCalledWith("desk", PANEL);
      expect(pending().session).toBeNull();
    }
  );

  it.each(TRIGGERS)(
    "a tab another window took over closes without the live-session warning (%s)",
    (trigger) => {
      useAppStore.setState({ isSessionWindowEvicted: (sid) => sid === "sess-win" });
      requestTabClose(terminal("win"), PANEL, trigger);
      expect(closeTab).toHaveBeenCalledWith("win", PANEL);
      expect(pending().session).toBeNull();
    }
  );

  it("a taken-over tab with a running automation names the run and where the session goes on", () => {
    useAppStore.setState({ isSessionWindowEvicted: (sid) => sid === "sess-win" });
    setWorkflowRunViewForTest(runOn("win"));
    requestTabClose(terminal("win"), PANEL, "pointer");
    expect(closeTab).not.toHaveBeenCalled();
    expect(pending().session).toMatchObject({
      kind: "tab",
      tabId: "win",
      automation: "“Deploy” (step 3 of 5)",
      keeps: "window",
    });
  });
});

describe("a running automation always asks (#9028)", () => {
  afterEach(() => setWorkflowRunViewForTest({ run: null, output: null }));

  it.each(TRIGGERS)("a live tab's confirm names the run (%s)", (trigger) => {
    setWorkflowRunViewForTest(runOn("live"));
    requestTabClose(terminal("live"), PANEL, trigger);
    expect(pending().session).toMatchObject({
      kind: "tab",
      tabId: "live",
      automation: "“Deploy” (step 3 of 5)",
    });
    expect(pending().session).not.toHaveProperty("keeps");
  });

  it("asks even when the close-confirm choice is 'never'", () => {
    seedSettings({ closeLiveSessionConfirm: "never" });
    setWorkflowRunViewForTest(runOn("live"));
    continueTabClose(terminal("live"), PANEL, "pointer");
    expect(closeTab).not.toHaveBeenCalled();
    expect(pending().session).toMatchObject({ tabId: "live", automation: expect.any(String) });
  });

  it("asks for a tab whose close ends no session", async () => {
    void ensureSessionSubscribed();
    harness.transport.setSession("dial", connecting());
    await flushSessionRegion();
    setWorkflowRunViewForTest(runOn("dial"));
    requestTabClose(terminal("dial", { sessionId: null }), PANEL, "pointer");
    expect(closeTab).not.toHaveBeenCalled();
    expect(pending().session).toMatchObject({ tabId: "dial", keeps: "none" });
  });

  it("asks for a background session, whatever its confirm setting", () => {
    setWorkflowRunViewForTest(runOn("bg"));
    requestTabClose(terminal("bg", { persistentConnectionId: "pc-1" }), PANEL, "pointer");
    expect(pending().session).toMatchObject({ tabId: "bg", keeps: "background" });
  });

  it("asks for a playback of typed keys too", () => {
    useAppStore.setState({
      macroPlayback: { macroId: "m1", macroName: "Login", tabId: "live", played: 1, total: 4 },
    });
    requestTabClose(terminal("live"), PANEL, "pointer");
    expect(pending().session).toMatchObject({ automation: "“Login” (25 % typed)" });
  });

  it("a run in another tab does not ask", () => {
    seedSettings({ closeLiveSessionConfirm: "never" });
    setWorkflowRunViewForTest(runOn("other"));
    requestTabClose(terminal("live"), PANEL, "pointer");
    expect(closeTab).toHaveBeenCalledWith("live", PANEL);
  });
});

/** A projected run of “Deploy” in `tabId`, at step 3 of 5. */
function runOn(tabId: string) {
  const run = {
    runId: `run-${tabId}`,
    workflowId: "w1",
    workflowName: "Deploy",
    tabId,
    label: null,
    total: 5,
    completed: 2,
  };
  return { run, runs: [run], output: null };
}
