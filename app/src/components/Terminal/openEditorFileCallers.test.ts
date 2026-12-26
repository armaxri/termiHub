/**
 * Terminal path links and the session-log Open button go to a file's open
 * editor, even in another window (#9257), through the shared
 * {@link openEditorFile} path of #9229: the other window is asked to show its
 * editor (at the link's line) and comes to the front, instead of a second
 * editor opening here. A file open nowhere else opens here, as before.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { toast } from "@/components/ui";
import { takeEditorReveal } from "@/components/FileEditor/editorReveal";
import { sessionLoggingStop } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { getComposedLayout } from "@/store/layoutHelpers";
import { seedLayoutState } from "@/test/layoutState";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { terminalTab } from "@/test/openTabsLayout";
import type { LeafPanel, PanelNode, TerminalTab } from "@/types/terminal";
import type { SavedConnection } from "@/types/connection";
import type { WindowLayoutReport } from "@/types/generated/WindowLayoutReport";
import { getAllLeaves } from "@/utils/panelTree";
import { SHOW_TAB_EVENT, handleShowTabRequest } from "@/utils/showTabInWindow";
import { stopSessionLogging } from "./sessionLoggingActions";
import { clearPathStatCache } from "./terminalPathStat";
import { openTerminalFileTarget } from "./terminalPathOpen";

const { collectWindowLayouts, focusWindow, emit } = vi.hoisted(() => ({
  collectWindowLayouts: vi.fn(() => Promise.resolve([] as WindowLayoutReport[])),
  focusWindow: vi.fn((_label: string) => Promise.resolve()),
  emit: vi.fn((_event: string, _payload?: unknown) => Promise.resolve()),
}));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  collectWindowLayouts: () => collectWindowLayouts(),
  focusWindow: (label: string) => focusWindow(label),
  localStat: vi.fn(() => Promise.resolve({ isDirectory: false })),
  sessionStat: vi.fn(() => Promise.resolve({ isDirectory: false })),
  sessionLoggingStop: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/event")>()),
  emit: (event: string, payload?: unknown) => emit(event, payload),
}));
vi.mock("@/components/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui")>()),
  toast: { success: vi.fn(), info: vi.fn(), failure: vi.fn() },
}));

setupConnectionsRegion();

const LOCAL_FILE = "/home/me/notes.md";
const REMOTE_FILE = "/etc/app/config.yml";
const LOG = "/logs/sessions/web-20261226-120000.log";
const PROD = { sessionId: "s-prod", connectionType: "ssh" };

function conn(id: string): SavedConnection {
  return {
    id,
    name: id,
    folderId: null,
    config: { type: "ssh", config: { host: `${id}.example` } },
  };
}

/** Window 2 has a local file, the session log and a file of saved connection `c-prod` open. */
const WINDOW_2: WindowLayoutReport = {
  label: "win-2",
  activeGroupIndex: 0,
  tabGroups: [
    {
      name: "Ops",
      layout: {
        type: "leaf",
        tabs: [
          { kind: "editor", title: "notes.md", editor: { filePath: LOCAL_FILE } },
          { kind: "editor", title: "web.log", editor: { filePath: LOG } },
          {
            kind: "editor",
            title: "config.yml",
            connectionRef: "c-prod",
            editor: { filePath: REMOTE_FILE, remote: true },
          },
        ],
      },
    },
  ],
};

function leaf(id: string, tabs: TerminalTab[]): LeafPanel {
  const activeTabId = tabs[0]?.id ?? null;
  return {
    type: "leaf",
    id,
    tabs: tabs.map((t) => ({ ...t, isActive: t.id === activeTabId })),
    activeTabId,
  };
}

/** This window: a terminal on saved connection `prod`, one on an unsaved host, no editor. */
function seed(extra: TerminalTab[] = []): void {
  const root: PanelNode = leaf("p-main", [
    { ...terminalTab("prod", "prod", "p-main", "c-prod"), sessionId: "s-prod" },
    { ...terminalTab("adhoc", "adhoc", "p-main"), sessionId: "s-adhoc" },
    ...extra,
  ]);
  seedLayoutState({
    tabGroups: [{ id: "g-main", name: "Main", rootPanel: root, activePanelId: "p-main" }],
    activeTabGroupId: "g-main",
    rootPanel: root,
    activePanelId: "p-main",
  });
}

function editors(): TerminalTab[] {
  return getComposedLayout(useAppStore.getState())
    .tabGroups.flatMap((g) => getAllLeaves(g.rootPanel).flatMap((l) => l.tabs))
    .filter((t) => t.contentType === "editor");
}

beforeEach(() => {
  useAppStore.setState({ ...useAppStore.getInitialState(), windowLabel: "main" });
  seedConnectionsRegion({ connections: [conn("c-prod")] });
  seed();
  clearPathStatCache();
  collectWindowLayouts.mockReset();
  collectWindowLayouts.mockResolvedValue([
    { label: "main", activeGroupIndex: 0, tabGroups: [] },
    WINDOW_2,
  ]);
  focusWindow.mockClear();
  emit.mockClear();
  vi.mocked(toast.success).mockClear();
  for (const path of [LOCAL_FILE, LOG, "/home/me/other.txt"]) takeEditorReveal(path);
});

describe("terminal path links (#9257)", () => {
  it("focuses the other window's editor of a local file, at the link's line", async () => {
    expect(await openTerminalFileTarget({ path: LOCAL_FILE, line: 12, col: 3 })).toBe(true);

    expect(emit).toHaveBeenCalledWith(SHOW_TAB_EVENT, {
      label: "win-2",
      target: { editor: { filePath: LOCAL_FILE, isRemote: false }, reveal: { line: 12, col: 3 } },
    });
    expect(focusWindow).toHaveBeenCalledWith("win-2");
    expect(editors()).toHaveLength(0);
    // The line went with the request, not to a later editor of this window.
    expect(takeEditorReveal(LOCAL_FILE)).toBeNull();
  });

  it("focuses the other window's editor of a remote file on the same saved connection", async () => {
    await openTerminalFileTarget({ path: REMOTE_FILE, session: PROD, tabId: "prod" });

    expect(emit).toHaveBeenCalledWith(SHOW_TAB_EVENT, {
      label: "win-2",
      target: { editor: { filePath: REMOTE_FILE, isRemote: true, connectionId: "c-prod" } },
    });
    expect(editors()).toHaveLength(0);
  });

  it("opens a file open nowhere else here, at the link's line", async () => {
    await openTerminalFileTarget({ path: "/home/me/other.txt", line: 4 });

    expect(emit).not.toHaveBeenCalled();
    expect(editors().map((t) => t.editorMeta?.filePath)).toEqual(["/home/me/other.txt"]);
    expect(takeEditorReveal("/home/me/other.txt")).toEqual({ line: 4, col: undefined });
  });

  it("opens a remote file of a session that is not a saved connection here", async () => {
    await openTerminalFileTarget({
      path: REMOTE_FILE,
      session: { sessionId: "s-adhoc", connectionType: "ssh" },
      tabId: "adhoc",
    });

    expect(emit).not.toHaveBeenCalled();
    expect(editors().map((t) => t.editorMeta?.filePath)).toEqual([REMOTE_FILE]);
  });
});

describe("the session-log Open button (#9257)", () => {
  async function clickOpen(): Promise<void> {
    vi.mocked(sessionLoggingStop).mockResolvedValue(LOG);
    await stopSessionLogging("s1");
    const opts = vi.mocked(toast.success).mock.calls[0][1] as { action?: { onClick: () => void } };
    opts.action?.onClick();
    await vi.waitFor(() => expect(focusWindow.mock.calls.length + editors().length).toBe(1));
  }

  it("focuses the other window's editor of the log", async () => {
    await clickOpen();

    expect(emit).toHaveBeenCalledWith(SHOW_TAB_EVENT, {
      label: "win-2",
      target: { editor: { filePath: LOG, isRemote: false } },
    });
    expect(focusWindow).toHaveBeenCalledWith("win-2");
    expect(editors()).toHaveLength(0);
  });

  it("opens the log here when no other window has it open", async () => {
    collectWindowLayouts.mockResolvedValue([]);
    await clickOpen();

    expect(emit).not.toHaveBeenCalled();
    expect(editors().map((t) => t.editorMeta?.filePath)).toEqual([LOG]);
  });
});

describe("the window that holds the editor (#9257)", () => {
  it("shows its editor and puts the cursor on the requested line", () => {
    const editor: TerminalTab = {
      id: "ed-notes",
      sessionId: null,
      title: "notes.md",
      connectionType: "local",
      contentType: "editor",
      config: { type: "local", config: {} },
      panelId: "p-main",
      isActive: false,
      editorMeta: { filePath: LOCAL_FILE, isRemote: false },
    };
    seed([editor]);

    handleShowTabRequest({
      label: "main",
      target: { editor: { filePath: LOCAL_FILE, isRemote: false }, reveal: { line: 9 } },
    });

    const layout = getComposedLayout(useAppStore.getState());
    expect(getAllLeaves(layout.rootPanel)[0].activeTabId).toBe("ed-notes");
    expect(takeEditorReveal(LOCAL_FILE)).toEqual({ line: 9 });
  });
});
