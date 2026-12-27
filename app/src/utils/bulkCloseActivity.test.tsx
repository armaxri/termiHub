/**
 * Bulk closes (panel, tab group, several tabs) under "only when a program is
 * running" (#6751): idle prompts close at once, a running program or a shell
 * that does not report what runs asks, and running programs are counted apart
 * from the other sessions.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { useAppStore } from "@/store/appStore";
import { layoutState } from "@/test/layoutState";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import {
  registerCommandMarkTracker,
  type CommandActivity,
  type CommandMarkTracker,
} from "@/services/commandMarks";
import { ensureSessionSubscribed } from "@/store/sessionBridge";
import {
  connecting,
  evicted,
  flushSessionRegion,
  idleReconnect,
  installSessionLifecycleHarness,
  reconnecting,
} from "@/test/sessionLifecycleRegionTestHarness";
import { getAllLeaves } from "./panelTree";
import { setWorkflowRunViewForTest } from "@/store/workflowRunBridge";
import { assessBulkClose, closePanelGuarded, closeTabGroupGuarded } from "./tabGroupCloseGuard";
import { closeTabsGuarded } from "./closeTabs";
import { getActiveTabGroupId, getLayoutTabGroups } from "@/store/layoutSelectors";

setupSettingsRegion();
const harness = installSessionLifecycleHarness();

const unregister: Array<() => void> = [];
function shellReports(tabId: string, activity: CommandActivity) {
  const tracker = { commandActivity: () => activity } as unknown as CommandMarkTracker;
  unregister.push(registerCommandMarkTracker(tabId, tracker));
}

/** A split whose new (active) panel holds one shell tab per given activity. */
function seedPanel(activities: CommandActivity[]): { panelId: string; tabIds: string[] } {
  useAppStore.getState().addTab("left", "local", undefined, { contentType: "editor" });
  act(() => useAppStore.getState().splitPanel("horizontal"));
  const panelId = layoutState().activePanelId!;
  const tabIds = activities.map((activity, i) => {
    const id = useAppStore.getState().addTab(`sh${i}`, "local", undefined, { panelId });
    shellReports(id, activity);
    return id;
  });
  return { panelId, tabIds };
}

const panelTabs = (panelId: string) =>
  getAllLeaves(layoutState().rootPanel).find((l) => l.id === panelId)?.tabs ?? [];

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  seedSettings({ closeLiveSessionConfirm: "running" });
});

afterEach(() => {
  while (unregister.length > 0) unregister.pop()?.();
});

describe("assessBulkClose — 'only when a program is running' (#6751)", () => {
  it("does not prompt when every session sits at an idle prompt", () => {
    const { panelId } = seedPanel([{ state: "idle" }, { state: "idle" }]);
    expect(assessBulkClose(panelTabs(panelId), "pointer")).toMatchObject({
      automationCount: 0,
      liveCount: 2,
      runningCount: 0,
      dirtyCount: 0,
      prompt: false,
    });
  });

  it("prompts and counts a running program apart from idle sessions", () => {
    const { panelId } = seedPanel([{ state: "idle" }, { state: "running", command: "make" }]);
    // Each ended session is a row of the shared loss list (#9148).
    expect(assessBulkClose(panelTabs(panelId), "shortcut").rows.sessions).toHaveLength(2);
    expect(assessBulkClose(panelTabs(panelId), "shortcut")).toMatchObject({
      automationCount: 0,
      liveCount: 2,
      runningCount: 1,
      dirtyCount: 0,
      prompt: true,
    });
  });

  it("prompts when a shell does not report what runs", () => {
    const { panelId } = seedPanel([{ state: "idle" }, { state: "unknown" }]);
    expect(assessBulkClose(panelTabs(panelId), "pointer")).toMatchObject({
      runningCount: 0,
      prompt: true,
    });
  });

  it("offers only the merge for a panel of idle prompts (#6750)", () => {
    // Nothing runs, so the close confirm alone would not ask; the dialog shows
    // because merging would keep the sessions the close ends.
    const { panelId } = seedPanel([{ state: "idle" }]);
    act(() => closePanelGuarded(panelId));
    expect(getAllLeaves(layoutState().rootPanel).map((l) => l.id)).toContain(panelId);
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "panel",
      runningCount: 0,
      mergeInto: { place: "Left" },
    });
  });

  it("asks before closing a panel with a running program, with the count", () => {
    const { panelId } = seedPanel([{ state: "running", command: "make" }, { state: "idle" }]);
    act(() => closePanelGuarded(panelId));
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "panel",
      panelId,
      liveCount: 2,
      runningCount: 1,
    });
  });
});

describe("assessBulkClose — connecting and reconnecting tabs (#8643)", () => {
  it("counts only the sessions a close ends, ignoring programs from before a drop", async () => {
    seedSettings({ closeLiveSessionConfirm: "always" });
    const running: CommandActivity = { state: "running", command: "tail" };
    const { panelId, tabIds } = seedPanel([running, running, running]);
    const [up, dropped, dialing] = tabIds;
    void ensureSessionSubscribed();
    harness.transport.setSession(
      dropped,
      reconnecting({ phase: "waiting", attempt: 1, delayMs: 30_000 })
    );
    harness.transport.setSession(dialing, connecting());
    await flushSessionRegion();
    expect(up).toBeDefined();
    expect(assessBulkClose(panelTabs(panelId), "pointer")).toMatchObject({
      automationCount: 0,
      liveCount: 1,
      runningCount: 1,
      dirtyCount: 0,
      prompt: true,
    });
  });

  it("counts a reconnecting agent session as live with an unknown activity", async () => {
    const { panelId, tabIds } = seedPanel([{ state: "running", command: "tail" }]);
    const agentTab = useAppStore.getState().addTab(
      "agent",
      "remote-session",
      {
        type: "remote-session",
        config: { agentId: "a1", sessionType: "shell" },
      },
      { panelId }
    );
    shellReports(agentTab, { state: "running", command: "tail" });
    void ensureSessionSubscribed();
    harness.transport.setSession(tabIds[0], reconnecting(idleReconnect()));
    harness.transport.setSession(agentTab, reconnecting(idleReconnect()));
    await flushSessionRegion();
    // The local shell's drop ends nothing; the agent's session may still run.
    expect(assessBulkClose(panelTabs(panelId), "pointer")).toMatchObject({
      automationCount: 0,
      liveCount: 1,
      runningCount: 0,
      dirtyCount: 0,
      prompt: true,
    });
  });
});

describe("assessBulkClose — taken-over tabs and running automations (#9027, #9028)", () => {
  afterEach(() => setWorkflowRunViewForTest({ run: null, output: null }));

  it("leaves a session another termiHub or window took over out of the count", async () => {
    seedSettings({ closeLiveSessionConfirm: "always" });
    const running: CommandActivity = { state: "running", command: "tail" };
    const { panelId, tabIds } = seedPanel([running, running, running]);
    const [, desk, win] = tabIds;
    const winSession = "sess-win";
    useAppStore.setState({ isSessionWindowEvicted: (sid) => sid === winSession });
    // The window take-over is keyed by session id.
    const tabs = panelTabs(panelId).map((t) =>
      t.id === win ? { ...t, sessionId: winSession } : t
    );
    void ensureSessionSubscribed();
    harness.transport.setSession(desk, evicted());
    await flushSessionRegion();
    expect(assessBulkClose(tabs, "pointer")).toMatchObject({
      liveCount: 1,
      runningCount: 1,
      prompt: true,
    });
  });

  it("counts the automations running in the tabs, and asks for them under 'never'", () => {
    seedSettings({ closeLiveSessionConfirm: "never" });
    const { panelId, tabIds } = seedPanel([{ state: "idle" }, { state: "idle" }]);
    const run = {
      runId: "r1",
      workflowId: "w1",
      workflowName: "Deploy",
      tabId: tabIds[1],
      label: null,
      total: 3,
      completed: 1,
    };
    setWorkflowRunViewForTest({ run, runs: [run], output: null });
    expect(assessBulkClose(panelTabs(panelId), "pointer")).toMatchObject({
      automationCount: 1,
      prompt: true,
    });
    closePanelGuarded(panelId);
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "panel",
      automationCount: 1,
    });
  });
});

// #9640: `create_connection` returned, the tab left `startingConnects` with its
// `sessionId`, but the `session.connected` fold has not reached the projected
// view, which still reads `connecting`. The session runs, so every bulk close
// asks before ending it, with an unknown activity (its marks are not settled).
describe("bulk closes ask for a created session that still reads connecting (#9640)", () => {
  /** Make `tabId` a created session: it has its id, the view still reads connecting. */
  async function created(tabId: string) {
    useAppStore.getState().setTabSessionId(tabId, `sess-${tabId}`);
    void ensureSessionSubscribed();
    harness.transport.setSession(tabId, connecting());
    await flushSessionRegion();
  }

  it("counts it as live with an unknown activity, ignoring idle marks", async () => {
    const { panelId, tabIds } = seedPanel([{ state: "idle" }]);
    await created(tabIds[0]);
    expect(assessBulkClose(panelTabs(panelId), "pointer")).toMatchObject({
      liveCount: 1,
      runningCount: 0,
      prompt: true,
      rows: {
        sessions: [{ tabId: tabIds[0], outcome: "terminate", activity: { state: "unknown" } }],
      },
    });
  });

  it("still ends nothing for a connect that is starting here", async () => {
    const { panelId, tabIds } = seedPanel([{ state: "idle" }]);
    useAppStore.getState().setConnectStarting(tabIds[0], "c-1");
    await created(tabIds[0]);
    expect(assessBulkClose(panelTabs(panelId), "pointer")).toMatchObject({
      liveCount: 0,
      prompt: false,
    });
  });

  it("the panel close asks", async () => {
    const { panelId, tabIds } = seedPanel([{ state: "idle" }]);
    await created(tabIds[0]);
    act(() => closePanelGuarded(panelId));
    expect(getAllLeaves(layoutState().rootPanel).map((l) => l.id)).toContain(panelId);
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "panel",
      panelId,
      liveCount: 1,
    });
  });

  it("the tab group close asks", async () => {
    const main = getActiveTabGroupId();
    useAppStore.getState().addTab("m", "local", undefined, { contentType: "editor" });
    useAppStore.getState().addTabGroup();
    const group = getActiveTabGroupId();
    const tabId = useAppStore.getState().addTab("sh", "local");
    shellReports(tabId, { state: "idle" });
    await created(tabId);
    act(() => closeTabGroupGuarded(group));
    expect(getLayoutTabGroups().map((g) => g.id)).toEqual([main, group]);
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "group",
      tabGroupId: group,
      liveCount: 1,
    });
  });

  it("closing several tabs asks", async () => {
    const { panelId, tabIds } = seedPanel([{ state: "idle" }, { state: "idle" }]);
    await created(tabIds[1]);
    const tabs = panelTabs(panelId);
    act(() => closeTabsGuarded(panelId, tabs));
    expect(panelTabs(panelId).map((t) => t.id)).toEqual(tabIds);
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "tabs",
      panelId,
      // The idle shell alone would close at once; the created session asks.
      liveCount: 2,
      runningCount: 0,
      tabCount: 2,
    });
  });
});
