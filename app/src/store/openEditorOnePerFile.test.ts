/**
 * One editor per file (#9229): opening a file already open in another tab
 * group shows that editor instead of opening a second, independent one; a
 * file open in another window is shown there with a show-tab request (#8683).
 * The same path on a different host is a different file.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { useAppStore } from "@/store/appStore";
import { getComposedLayout } from "@/store/layoutHelpers";
import { seedLayoutState } from "@/test/layoutState";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { terminalTab } from "@/test/openTabsLayout";
import type { LeafPanel, PanelNode, TabGroup, TerminalTab } from "@/types/terminal";
import type { SavedConnection } from "@/types/connection";
import type { WindowLayoutReport } from "@/types/generated/WindowLayoutReport";
import { getAllLeaves } from "@/utils/panelTree";
import { SHOW_TAB_EVENT, openEditorFile } from "@/utils/showTabInWindow";
import { resolveShowTab } from "./otherWindowTabs";

const { collectWindowLayouts, focusWindow, emit } = vi.hoisted(() => ({
  collectWindowLayouts: vi.fn(() => Promise.resolve([] as WindowLayoutReport[])),
  focusWindow: vi.fn((_label: string) => Promise.resolve()),
  emit: vi.fn((_event: string, _payload?: unknown) => Promise.resolve()),
}));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  collectWindowLayouts: () => collectWindowLayouts(),
  focusWindow: (label: string) => focusWindow(label),
}));
vi.mock("@tauri-apps/api/event", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/event")>()),
  emit: (event: string, payload?: unknown) => emit(event, payload),
}));

setupConnectionsRegion();

function conn(id: string): SavedConnection {
  return {
    id,
    name: id,
    folderId: null,
    config: { type: "ssh", config: { host: `${id}.example` } },
  };
}

const FILE = "/etc/app/config.yml";

/** A live terminal tab holding session `sessionId` of saved connection `connectionId`. */
function sessionTab(id: string, panelId: string, sessionId: string, connectionId: string) {
  return { ...terminalTab(id, id, panelId, connectionId), sessionId };
}

/** The editor of {@link FILE} on the session of terminal tab `ownerId`. */
function editorTab(id: string, panelId: string, ownerId: string, sessionId: string): TerminalTab {
  return {
    id,
    sessionId: null,
    title: "config.yml",
    connectionType: "local",
    contentType: "editor",
    config: { type: "local", config: {} },
    panelId,
    isActive: false,
    editorMeta: {
      filePath: FILE,
      isRemote: true,
      sessionBrowser: { sessionId, connectionType: "ssh" },
      sessionKey: `session:${ownerId}`,
      connectionId: "c-prod",
    },
  };
}

function leaf(id: string, tabs: TerminalTab[]): LeafPanel {
  const activeTabId = tabs[0]?.id ?? null;
  return {
    type: "leaf",
    id,
    tabs: tabs.map((t) => ({ ...t, isActive: t.id === activeTabId })),
    activeTabId,
  };
}

/**
 * Group "Main" (active) holds a terminal on host `staging`; group "Lab" holds
 * a terminal on host `prod` and the editor of {@link FILE} on that session.
 */
function seed(): void {
  const mainRoot: PanelNode = leaf("p-main", [
    sessionTab("staging", "p-main", "s-staging", "c-staging"),
  ]);
  const labRoot: PanelNode = leaf("p-lab", [
    sessionTab("prod", "p-lab", "s-prod", "c-prod"),
    editorTab("ed-prod", "p-lab", "prod", "s-prod"),
  ]);
  const tabGroups: TabGroup[] = [
    { id: "g-main", name: "Main", rootPanel: mainRoot, activePanelId: "p-main" },
    { id: "g-lab", name: "Lab", rootPanel: labRoot, activePanelId: "p-lab" },
  ];
  seedLayoutState({
    tabGroups,
    activeTabGroupId: "g-main",
    rootPanel: mainRoot,
    activePanelId: "p-main",
  });
}

function editors(): TerminalTab[] {
  return getComposedLayout(useAppStore.getState())
    .tabGroups.flatMap((g) => getAllLeaves(g.rootPanel).flatMap((l) => l.tabs))
    .filter((t) => t.contentType === "editor");
}

function activeTabOfActiveGroup(): string | null {
  const layout = getComposedLayout(useAppStore.getState());
  return (
    getAllLeaves(layout.rootPanel).find((l) => l.id === layout.activePanelId)?.activeTabId ?? null
  );
}

beforeEach(() => {
  useAppStore.setState({ ...useAppStore.getInitialState(), windowLabel: "main" });
  seedConnectionsRegion({ connections: [conn("c-prod"), conn("c-staging")] });
  seed();
  collectWindowLayouts.mockReset();
  collectWindowLayouts.mockResolvedValue([]);
  focusWindow.mockClear();
  emit.mockClear();
});

describe("openEditorTab across tab groups (#9229)", () => {
  it("shows the editor open in another group instead of opening a second one", () => {
    useAppStore
      .getState()
      .openEditorTab(FILE, true, null, { sessionId: "s-prod", connectionType: "ssh" });

    const layout = getComposedLayout(useAppStore.getState());
    expect(editors().map((t) => t.id)).toEqual(["ed-prod"]);
    expect(layout.activeTabGroupId).toBe("g-lab");
    expect(layout.activePanelId).toBe("p-lab");
    expect(activeTabOfActiveGroup()).toBe("ed-prod");
  });

  it("opens a new editor for the same path on a different host", () => {
    useAppStore
      .getState()
      .openEditorTab(FILE, true, null, { sessionId: "s-staging", connectionType: "ssh" });

    const layout = getComposedLayout(useAppStore.getState());
    expect(editors()).toHaveLength(2);
    expect(layout.activeTabGroupId).toBe("g-main");
    const created = editors().find((t) => t.id !== "ed-prod");
    expect(created?.editorMeta?.sessionKey).toBe("session:staging");
    expect(activeTabOfActiveGroup()).toBe(created?.id);
  });

  it("keeps reusing the editor in the active group", () => {
    useAppStore.getState().setActiveTabGroup("g-lab");
    useAppStore
      .getState()
      .openEditorTab(FILE, true, null, { sessionId: "s-prod", connectionType: "ssh" });

    expect(editors().map((t) => t.id)).toEqual(["ed-prod"]);
    expect(activeTabOfActiveGroup()).toBe("ed-prod");
  });
});

/** Window 2 has {@link FILE} of saved connection `c-prod` open, and a local file. */
const WINDOW_2: WindowLayoutReport = {
  label: "win-2",
  activeGroupIndex: 0,
  tabGroups: [
    {
      name: "Ops",
      layout: {
        type: "leaf",
        tabs: [
          {
            kind: "editor",
            title: "config.yml",
            connectionRef: "c-prod",
            editor: { filePath: FILE, remote: true },
          },
          { kind: "editor", title: "notes.md", editor: { filePath: "/home/me/notes.md" } },
        ],
      },
    },
  ],
};

/** This window holds only a terminal on `prod`, with no editor. */
function seedWithoutEditor(): void {
  const root: PanelNode = leaf("p-main", [sessionTab("prod", "p-main", "s-prod", "c-prod")]);
  seedLayoutState({
    tabGroups: [{ id: "g-main", name: "Main", rootPanel: root, activePanelId: "p-main" }],
    activeTabGroupId: "g-main",
    rootPanel: root,
    activePanelId: "p-main",
  });
}

describe("openEditorFile across windows (#9229)", () => {
  beforeEach(() => {
    seedWithoutEditor();
    collectWindowLayouts.mockResolvedValue([
      { label: "main", activeGroupIndex: 0, tabGroups: [] },
      WINDOW_2,
    ]);
  });

  it("asks the other window to show its editor of the remote file", async () => {
    await openEditorFile(FILE, true, null, { sessionId: "s-prod", connectionType: "ssh" });

    expect(emit).toHaveBeenCalledWith(SHOW_TAB_EVENT, {
      label: "win-2",
      target: { editor: { filePath: FILE, isRemote: true, connectionId: "c-prod" } },
    });
    expect(focusWindow).toHaveBeenCalledWith("win-2");
    expect(editors()).toHaveLength(0);
  });

  it("asks the other window to show its editor of a local file", async () => {
    await openEditorFile("/home/me/notes.md", false);

    expect(emit).toHaveBeenCalledWith(SHOW_TAB_EVENT, {
      label: "win-2",
      target: { editor: { filePath: "/home/me/notes.md", isRemote: false } },
    });
    expect(editors()).toHaveLength(0);
  });

  it("opens here when the other window has the path open on a different host", async () => {
    const root: PanelNode = leaf("p-main", [
      sessionTab("staging", "p-main", "s-staging", "c-staging"),
    ]);
    seedLayoutState({
      tabGroups: [{ id: "g-main", name: "Main", rootPanel: root, activePanelId: "p-main" }],
      activeTabGroupId: "g-main",
      rootPanel: root,
      activePanelId: "p-main",
    });

    await openEditorFile(FILE, true, null, { sessionId: "s-staging", connectionType: "ssh" });

    expect(emit).not.toHaveBeenCalled();
    expect(editors().map((t) => t.editorMeta?.connectionId)).toEqual(["c-staging"]);
  });

  it("opens here when the other windows cannot be read", async () => {
    collectWindowLayouts.mockRejectedValue(new Error("no ipc"));

    await openEditorFile("/home/me/notes.md", false);

    expect(emit).not.toHaveBeenCalled();
    expect(editors()).toHaveLength(1);
  });

  it("the other window finds its editor from the request", () => {
    seed();
    const tabId = resolveShowTab(
      getComposedLayout(useAppStore.getState()),
      { editor: { filePath: FILE, isRemote: true, connectionId: "c-prod" } },
      [conn("c-prod")]
    );
    expect(tabId).toBe("ed-prod");
    expect(
      resolveShowTab(
        getComposedLayout(useAppStore.getState()),
        { editor: { filePath: FILE, isRemote: true, connectionId: "c-staging" } },
        [conn("c-prod")]
      )
    ).toBeNull();
  });
});
