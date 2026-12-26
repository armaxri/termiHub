/**
 * Tests for broadcast target-selection: scope resolution and dynamic membership
 * (#1956).
 *
 * Covers `resolveBroadcastTargetTabIds` for each scope (all / panel / custom,
 * including non-terminal exclusion) and the `refreshBroadcastMembership` rule
 * that auto-adds terminals opened during an active broadcast per scope.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// The store pulls in the full service graph on import; stub the modules with
// side effects at load time (mirrors the sibling broadcast-slice suite).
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

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

import { useAppStore, resolveBroadcastTargetTabIds } from "./appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { currentBroadcastView, ensureBroadcastSubscribed } from "./broadcastBridge";
import { installBroadcastHarness } from "@/test/broadcastHarness";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import type {
  LeafPanel,
  PanelNode,
  SplitContainer,
  TerminalTab,
  TabContentType,
  ConnectionType,
} from "@/types/terminal";

interface SeedTab {
  id: string;
  panelId?: string;
  contentType?: TabContentType;
  connectionType?: ConnectionType;
  sessionId?: string | null;
}

function makeTab({
  id,
  panelId = "leaf-1",
  contentType = "terminal",
  connectionType = "local",
  sessionId = `sess-${id}`,
}: SeedTab): TerminalTab {
  return {
    id,
    sessionId,
    title: id,
    connectionType,
    contentType,
    config: { type: "local", config: {} },
    panelId,
    isActive: false,
  };
}

function leaf(id: string, tabs: TerminalTab[]): LeafPanel {
  return { type: "leaf", id, tabs, activeTabId: tabs[0]?.id ?? null };
}

/** Seed the active tab group with a given panel tree, keeping `tabContent`
 * complete for every seeded tab — the production invariant the layout mirror
 * relies on to source content solely from the map (#2566). A bare
 * `setState({ rootPanel })` bypasses the reducers that keep them in sync. */
function seed(root: PanelNode) {
  const tabContent: Record<string, import("@/types/terminal").TabContent> = {};
  for (const l of getAllLeaves(root)) {
    for (const t of l.tabs) {
      const { panelId: _p, isActive: _a, ...content } = t;
      tabContent[t.id] = content;
    }
  }
  seedLayoutState({ rootPanel: root, activePanelId: "leaf-1", tabContent });
}

describe("resolveBroadcastTargetTabIds (#1956)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("'all' resolves every terminal tab, excluding non-terminal tabs", () => {
    seed(
      leaf("leaf-1", [
        makeTab({ id: "src" }),
        makeTab({ id: "t2" }),
        makeTab({ id: "editor", contentType: "editor" }),
        makeTab({ id: "sftp", contentType: "file-browser" }),
      ])
    );
    const result = resolveBroadcastTargetTabIds(layoutState(), "all", "src").sort();
    expect(result).toEqual(["src", "t2"]);
  });

  it("'panel' resolves only terminals in the source's panel", () => {
    const split: SplitContainer = {
      type: "split",
      id: "root",
      direction: "horizontal",
      children: [
        leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" })]),
        leaf("leaf-2", [
          makeTab({ id: "t3", panelId: "leaf-2" }),
          makeTab({ id: "t4", panelId: "leaf-2" }),
        ]),
      ],
    };
    seed(split);
    // Source lives in leaf-1 → only leaf-1 terminals.
    expect(resolveBroadcastTargetTabIds(layoutState(), "panel", "src").sort()).toEqual([
      "src",
      "t2",
    ]);
    // Source in leaf-2 → only leaf-2 terminals.
    expect(resolveBroadcastTargetTabIds(layoutState(), "panel", "t3").sort()).toEqual(["t3", "t4"]);
  });

  it("'panel' excludes non-terminal tabs in the same panel", () => {
    seed(
      leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "editor", contentType: "editor" })])
    );
    expect(resolveBroadcastTargetTabIds(layoutState(), "panel", "src")).toEqual(["src"]);
  });

  it("'custom' resolves to [] — membership comes from the picker, not the scope", () => {
    seed(leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" })]));
    expect(resolveBroadcastTargetTabIds(layoutState(), "custom", "src")).toEqual([]);
  });

  it("'panel' returns [] when the source tab is not found", () => {
    seed(leaf("leaf-1", [makeTab({ id: "src" })]));
    expect(resolveBroadcastTargetTabIds(layoutState(), "panel", "ghost")).toEqual([]);
  });

  it("resolves within the source's OWN group, not the active group (#1980)", () => {
    // Regression: a source in a non-active tab group must resolve targets in ITS
    // group's tree — never the active group's — so broadcast input can't silently
    // reach a terminal in a different, invisible group.
    const groupA = leaf("leaf-A", [
      makeTab({ id: "srcA", panelId: "leaf-A" }),
      makeTab({ id: "a2", panelId: "leaf-A" }),
    ]);
    const groupB = leaf("leaf-B", [makeTab({ id: "b1", panelId: "leaf-B" })]);
    seedLayoutState({
      // Active group is B; its live tree is `rootPanel`. Group A is inactive and
      // keeps its tree in `group.rootPanel`.
      activeTabGroupId: "gB",
      rootPanel: groupB,
      activePanelId: "leaf-B",
      tabGroups: [
        { id: "gA", name: "A", rootPanel: groupA, activePanelId: "leaf-A" },
        { id: "gB", name: "B", rootPanel: groupB, activePanelId: "leaf-B" },
      ],
    });
    // Source lives in the INACTIVE group A → targets are A's terminals only.
    expect(resolveBroadcastTargetTabIds(layoutState(), "all", "srcA").sort()).toEqual([
      "a2",
      "srcA",
    ]);
    // The active group B's terminal is never pulled in for a source in A.
    expect(resolveBroadcastTargetTabIds(layoutState(), "all", "srcA")).not.toContain("b1");
    // And a source in the active group B resolves B's terminals only.
    expect(resolveBroadcastTargetTabIds(layoutState(), "all", "b1")).toEqual(["b1"]);
  });
});

describe("refreshBroadcastMembership — dynamic add on open (#1956)", () => {
  let harness: ReturnType<typeof installBroadcastHarness>;

  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
    harness = installBroadcastHarness();
    await ensureBroadcastSubscribed();
  });

  afterEach(() => {
    harness.teardown();
  });

  it("no-op when broadcast is inactive", () => {
    seed(leaf("leaf-1", [makeTab({ id: "src" })]));
    useAppStore.getState().refreshBroadcastMembership();
    expect(currentBroadcastView().targetTabIds).toHaveLength(0);
  });

  it("'all' auto-adds a terminal opened during broadcast", () => {
    seed(leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" })]));
    useAppStore.getState().startBroadcast("all", "src", ["t2"]);

    // A new terminal appears in the tree, then membership refreshes.
    seed(leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" }), makeTab({ id: "t3" })]));
    useAppStore.getState().refreshBroadcastMembership();

    expect([...currentBroadcastView().targetTabIds].sort()).toEqual(["src", "t2", "t3"]);
  });

  it("'all' does not add a non-terminal tab opened during broadcast", () => {
    seed(leaf("leaf-1", [makeTab({ id: "src" })]));
    useAppStore.getState().startBroadcast("all", "src", []);

    seed(
      leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "editor", contentType: "editor" })])
    );
    useAppStore.getState().refreshBroadcastMembership();

    expect([...currentBroadcastView().targetTabIds]).toEqual(["src"]);
  });

  it("'panel' auto-adds only terminals opened in the source panel", () => {
    const split: SplitContainer = {
      type: "split",
      id: "root",
      direction: "horizontal",
      children: [
        leaf("leaf-1", [makeTab({ id: "src" })]),
        leaf("leaf-2", [makeTab({ id: "t3", panelId: "leaf-2" })]),
      ],
    };
    seed(split);
    useAppStore.getState().startBroadcast("panel", "src", []);

    // Open one terminal in each panel.
    const split2: SplitContainer = {
      type: "split",
      id: "root",
      direction: "horizontal",
      children: [
        leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" })]),
        leaf("leaf-2", [
          makeTab({ id: "t3", panelId: "leaf-2" }),
          makeTab({ id: "t4", panelId: "leaf-2" }),
        ]),
      ],
    };
    seed(split2);
    useAppStore.getState().refreshBroadcastMembership();

    // Only the terminal opened in the source panel (leaf-1) is added.
    expect([...currentBroadcastView().targetTabIds].sort()).toEqual(["src", "t2"]);
  });

  it("'custom' never auto-adds a terminal opened during broadcast", () => {
    seed(leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" })]));
    useAppStore.getState().startBroadcast("custom", "src", ["t2"]);

    seed(leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" }), makeTab({ id: "t3" })]));
    useAppStore.getState().refreshBroadcastMembership();

    expect([...currentBroadcastView().targetTabIds].sort()).toEqual(["src", "t2"]);
  });

  it("addTab wires the auto-add: opening a terminal under 'all' extends the set", () => {
    seed(leaf("leaf-1", [makeTab({ id: "src" })]));
    useAppStore.getState().startBroadcast("all", "src", []);

    const newId = useAppStore
      .getState()
      .addTab("Terminal", "local", { type: "local", config: {} }, { panelId: "leaf-1" });

    expect(currentBroadcastView().targetTabIds).toContain(newId);
  });
});

describe("manual Add / Remove under a derived scope sticks (#9165)", () => {
  let harness: ReturnType<typeof installBroadcastHarness>;

  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
    harness = installBroadcastHarness();
    await ensureBroadcastSubscribed();
  });

  afterEach(() => {
    harness.teardown();
  });

  /** Open a terminal in leaf-1 through the real `addTab`, which runs the refresh. */
  const openTerminal = () =>
    useAppStore
      .getState()
      .addTab("Terminal", "local", { type: "local", config: {} }, { panelId: "leaf-1" });

  it("a target removed under 'all' stays removed when a new tab opens", () => {
    seed(leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" }), makeTab({ id: "t3" })]));
    useAppStore.getState().startBroadcast("all", "src", ["t2", "t3"]);

    useAppStore.getState().removeBroadcastTargetByHand("t2");
    expect(currentBroadcastView().scope).toBe("custom");
    expect([...currentBroadcastView().targetTabIds].sort()).toEqual(["src", "t3"]);

    const opened = openTerminal();
    const members = currentBroadcastView().targetTabIds;
    expect(members).not.toContain("t2");
    // Custom never auto-adds, so the new terminal does not join either.
    expect(members).not.toContain(opened);
    expect([...members].sort()).toEqual(["src", "t3"]);
  });

  it("a target added under 'all' is still a member when a new tab opens", () => {
    seed(leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" }), makeTab({ id: "t3" })]));
    useAppStore.getState().startBroadcast("all", "src", ["t2", "t3"]);
    useAppStore.getState().removeBroadcastTargetByHand("t3");

    useAppStore.getState().addBroadcastTargetByHand("t3");
    expect(currentBroadcastView().scope).toBe("custom");

    openTerminal();
    expect(currentBroadcastView().targetTabIds).toContain("t3");
  });

  it("a target added from another panel under 'panel' survives the next tab opening", () => {
    const split: SplitContainer = {
      type: "split",
      id: "root",
      direction: "horizontal",
      children: [
        leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" })]),
        leaf("leaf-2", [makeTab({ id: "t3", panelId: "leaf-2" })]),
      ],
    };
    seed(split);
    useAppStore.getState().startBroadcast("panel", "src", ["t2"]);

    useAppStore.getState().addBroadcastTargetByHand("t3");
    expect(currentBroadcastView().scope).toBe("custom");
    expect([...currentBroadcastView().targetTabIds].sort()).toEqual(["src", "t2", "t3"]);

    openTerminal();
    expect([...currentBroadcastView().targetTabIds].sort()).toEqual(["src", "t2", "t3"]);
  });

  it("converts with one broadcast.start, keeping the source", () => {
    seed(leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" })]));
    useAppStore.getState().startBroadcast("all", "src", ["t2"]);
    harness.transport.dispatched = [];

    useAppStore.getState().removeBroadcastTargetByHand("t2");

    expect(harness.transport.kinds()).toEqual(["broadcast.start"]);
    expect(currentBroadcastView().active).toBe(true);
    expect(currentBroadcastView().sourceTabId).toBe("src");
  });

  it("under 'custom' a manual change is a plain add/remove", () => {
    seed(leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" }), makeTab({ id: "t3" })]));
    useAppStore.getState().startBroadcast("custom", "src", ["t2"]);
    harness.transport.dispatched = [];

    useAppStore.getState().addBroadcastTargetByHand("t3");
    useAppStore.getState().removeBroadcastTargetByHand("t2");

    expect(harness.transport.kinds()).toEqual(["broadcast.addTarget", "broadcast.removeTarget"]);
    expect([...currentBroadcastView().targetTabIds].sort()).toEqual(["src", "t3"]);
  });

  it("never removes the source by converting the scope", () => {
    seed(leaf("leaf-1", [makeTab({ id: "src" }), makeTab({ id: "t2" })]));
    useAppStore.getState().startBroadcast("all", "src", ["t2"]);

    useAppStore.getState().removeBroadcastTargetByHand("src");

    expect(currentBroadcastView().scope).toBe("all");
    expect(harness.transport.kinds().filter((k) => k === "broadcast.start")).toHaveLength(1);
  });
});
