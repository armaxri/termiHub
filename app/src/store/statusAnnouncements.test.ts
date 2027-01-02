/**
 * Off-screen state announcements (#6595): a background tab's session end and an
 * agent's unexpected drop are spoken through the app-level announcer, while the
 * visible tab (its overlay speaks) and user-initiated changes stay silent.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  getSettings: vi.fn(() =>
    Promise.resolve({ version: "1", externalConnectionFiles: [], powerMonitoringEnabled: true })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn(() => vi.fn()) }));

import type { PanelNode, TabGroup, TerminalTab } from "@/types/terminal";
import { useAppStore } from "./appStore";
import { seedLayoutState } from "@/test/layoutState";
import {
  authFailed,
  connected,
  connecting,
  disconnected,
  failed,
  reconnecting,
} from "@/test/sessionLifecycleRegionTestHarness";
import {
  ANNOUNCE_COALESCE_MS,
  onAnnouncement,
  resetAnnouncerForTest,
  type ComposedAnnouncement,
} from "@/services/announcer";
import {
  agentTransitionAnnouncement,
  announceSessionTransitions,
  sessionEndOutcome,
  type AgentTransition,
} from "./statusAnnouncements";
import type { ProjectedSessionLifecycle } from "./sessionBridge";

const SSH = { type: "ssh", config: { host: "h", username: "u" } } as TerminalTab["config"];

function tab(id: string, panelId: string, title = id): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title,
    connectionType: "ssh",
    contentType: "terminal",
    config: SSH,
    panelId,
    isActive: false,
  };
}

/**
 * Active group: two panes. Pane 1 shows `web` (hidden: `prod-db`), pane 2 shows
 * `api` (hidden: `logs`). Group "Ops" (inactive) holds `ops-shell`.
 */
function seedTwoPanesAndAGroup(): void {
  const rootPanel: PanelNode = {
    type: "split",
    id: "split",
    direction: "horizontal",
    children: [
      {
        type: "leaf",
        id: "p1",
        tabs: [tab("web", "p1"), tab("prod-db", "p1")],
        activeTabId: "web",
      },
      { type: "leaf", id: "p2", tabs: [tab("api", "p2"), tab("logs", "p2")], activeTabId: "api" },
    ],
  } as PanelNode;
  const opsRoot: PanelNode = {
    type: "leaf",
    id: "o1",
    tabs: [tab("ops-shell", "o1")],
    activeTabId: "ops-shell",
  };
  const groups: TabGroup[] = [
    { id: "g-main", name: "Main", rootPanel, activePanelId: "p1" },
    { id: "g-ops", name: "Ops", rootPanel: opsRoot, activePanelId: "o1" },
  ];
  seedLayoutState({
    tabGroups: groups,
    activeTabGroupId: "g-main",
    rootPanel,
    activePanelId: "p1",
  });
  useAppStore.setState({ zoomedTabId: null });
}

describe("background tab announcements (#6595)", () => {
  let spoken: ComposedAnnouncement[];

  beforeEach(() => {
    vi.useFakeTimers();
    resetAnnouncerForTest();
    spoken = [];
    onAnnouncement((a) => spoken.push(a));
    seedTwoPanesAndAGroup();
  });

  afterEach(() => {
    resetAnnouncerForTest();
    vi.useRealTimers();
  });

  function transition(
    tabs: string[],
    before: ProjectedSessionLifecycle,
    after: ProjectedSessionLifecycle
  ): void {
    const prev = Object.fromEntries(tabs.map((t) => [t, before]));
    const next = Object.fromEntries(tabs.map((t) => [t, after]));
    announceSessionTransitions(next, prev);
    vi.advanceTimersByTime(ANNOUNCE_COALESCE_MS);
  }

  it("announces a background tab that disconnects, naming its pane", () => {
    transition(["prod-db"], connected(), disconnected("unexpected"));
    expect(spoken).toEqual([
      { message: "prod-db disconnected (tab in pane 1).", politeness: "assertive" },
    ]);
  });

  it("does not announce the visible tab: its overlay already does", () => {
    transition(["web"], connected(), disconnected("unexpected"));
    transition(["api"], connected(), failed("boom"));
    expect(spoken).toEqual([]);
  });

  it("a zoomed tab is the only visible one", () => {
    useAppStore.setState({ zoomedTabId: "api" });
    transition(["web"], connected(), disconnected("unexpected"));
    expect(spoken).toEqual([
      { message: "web disconnected (tab in pane 1).", politeness: "assertive" },
    ]);
  });

  it("names the tab group of a tab in another group", () => {
    transition(
      ["ops-shell"],
      reconnecting({ phase: "connecting", attempt: 3, delayMs: 0 }),
      failed("x")
    );
    expect(spoken).toEqual([
      { message: "ops-shell could not reconnect (tab in group Ops).", politeness: "assertive" },
    ]);
  });

  it("folds several background drops into one sentence", () => {
    transition(["prod-db", "logs", "ops-shell", "web"], connected(), disconnected("unexpected"));
    expect(spoken).toEqual([
      {
        message: "3 background tabs disconnected: prod-db, logs and ops-shell.",
        politeness: "assertive",
      },
    ]);
  });

  it("announces a background tab whose first connect fails (#10319)", () => {
    transition(["prod-db"], connecting(), failed("connection refused"));
    expect(spoken).toEqual([
      { message: "prod-db could not connect (tab in pane 1).", politeness: "assertive" },
    ]);
  });

  it("announces a background tab refused sign-in on its first connect (#10319)", () => {
    transition(["ops-shell"], connecting(), authFailed());
    expect(spoken).toEqual([
      { message: "ops-shell was refused sign-in (tab in group Ops).", politeness: "assertive" },
    ]);
  });

  it("does not announce a visible tab's first-connect failure: its overlay speaks (#10319)", () => {
    transition(["web"], connecting(), failed("connection refused"));
    transition(["api"], connecting(), authFailed());
    expect(spoken).toEqual([]);
  });

  it("folds several background first-connect failures into one sentence (#10319)", () => {
    transition(["prod-db", "logs", "ops-shell", "web"], connecting(), failed("boom"));
    expect(spoken).toEqual([
      {
        message: "3 background tabs could not connect: prod-db, logs and ops-shell.",
        politeness: "assertive",
      },
    ]);
  });

  it("stays silent for a background connect that succeeds or is cancelled (#10319)", () => {
    transition(["prod-db"], connecting(), connected());
    transition(["logs"], connecting(), disconnected("user"));
    expect(spoken).toEqual([]);
  });

  it("stays silent for a user end and for tabs of another window", () => {
    transition(["prod-db"], connected(), disconnected("user"));
    transition(["someone-elses-tab"], connected(), disconnected("unexpected"));
    expect(spoken).toEqual([]);
  });
});

describe("sessionEndOutcome (#6595)", () => {
  it("speaks a clean exit politely", () => {
    expect(sessionEndOutcome(connected(), disconnected("normal"))).toEqual({
      verb: "exited",
      politeness: "polite",
    });
  });

  it("ignores unknown sessions, unchanged statuses and first-connect successes", () => {
    expect(sessionEndOutcome(undefined, disconnected("unexpected"))).toBeNull();
    expect(sessionEndOutcome(connecting(), connected())).toBeNull();
    expect(sessionEndOutcome(connecting(), disconnected("user"))).toBeNull();
    expect(sessionEndOutcome(connected(), connected())).toBeNull();
  });

  it("speaks a first-connect failure and a refused sign-in assertively (#10319)", () => {
    expect(sessionEndOutcome(connecting(), failed("x"))).toEqual({
      verb: "could not connect",
      politeness: "assertive",
    });
    expect(sessionEndOutcome(connecting(), authFailed())).toEqual({
      verb: "was refused sign-in",
      politeness: "assertive",
    });
  });
});

describe("agentTransitionAnnouncement (#6595)", () => {
  const base: AgentTransition = {
    agentId: "a1",
    name: "edge",
    previous: "connected",
    next: "connected",
    userEnd: false,
    updatePending: false,
  };
  const say = (t: Partial<AgentTransition>) => {
    const item = agentTransitionAnnouncement({ ...base, ...t });
    return item && { text: item.text, politeness: item.politeness };
  };

  it("speaks a successful connect politely", () => {
    expect(say({ previous: "connecting", next: "connected" })).toEqual({
      text: "Connected to edge",
      politeness: "polite",
    });
  });

  it("speaks an unexpected drop assertively and the recovery politely", () => {
    expect(say({ previous: "connected", next: "reconnecting" })).toEqual({
      text: "Lost connection to edge, reconnecting",
      politeness: "assertive",
    });
    expect(say({ previous: "reconnecting", next: "connected" })).toEqual({
      text: "edge reconnected",
      politeness: "polite",
    });
    expect(say({ previous: "reconnecting", next: "disconnected" })).toEqual({
      text: "Couldn't reconnect to “edge”",
      politeness: "assertive",
    });
    expect(say({ previous: "connected", next: "disconnected" })).toEqual({
      text: "edge disconnected",
      politeness: "assertive",
    });
  });

  it("stays silent for a user disconnect, a failed connect (toasted) and an update reconnect", () => {
    expect(say({ previous: "connected", next: "disconnected", userEnd: true })).toBeNull();
    expect(say({ previous: "connecting", next: "disconnected" })).toBeNull();
    expect(say({ previous: "connected", next: "reconnecting", updatePending: true })).toBeNull();
    expect(say({ previous: "reconnecting", next: "connected", updatePending: true })).toBeNull();
    expect(say({ previous: "connected", next: "connected" })).toBeNull();
  });
});
