/**
 * Regression test for the nightly workspace-restore failure after #10044: a
 * restored split must keep focus on the pane saved as focused (#7057).
 *
 * Since #10044 focus entering a pane makes it the active one. Every terminal
 * focused itself when it became visible, so on a workspace launch the first
 * pane's terminal mounted, took focus and activated the first pane over the
 * saved one. A terminal shown in a pane that is not the active one now leaves
 * focus alone; the active pane's terminal still takes it.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal } from "./Terminal";
import { TerminalPortalProvider } from "./TerminalRegistry";
import { mockXtermInstances } from "@/test/mockXterm";
import { createTerminal } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { getActivePanelId } from "@/store/layoutSelectors";
import { buildTabGroupsFromWorkspace } from "@/utils/workspaceLayout";
import { getAllLeaves } from "@/utils/panelTree";
import type { WorkspaceTabGroupDef } from "@/types/workspace";
import type { SavedConnection } from "@/types/connection";

vi.mock("@xterm/xterm", async () => {
  const { MockXTerm } = await import("@/test/mockXterm");
  return { Terminal: MockXTerm };
});

vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class {
    dispose = vi.fn();
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit = vi.fn();
    proposeDimensions = vi.fn(() => ({ cols: 80, rows: 24 }));
    dispose = vi.fn();
  },
}));

vi.mock("@xterm/addon-unicode11", () => ({
  Unicode11Addon: class {
    dispose = vi.fn();
  },
}));

vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    dispose = vi.fn();
    onDidChangeResults = vi.fn(() => ({ dispose: vi.fn() }));
  },
}));

vi.mock("@xterm/addon-serialize", () => ({
  SerializeAddon: class {
    dispose = vi.fn();
    serialize = vi.fn(() => "");
  },
}));

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    dispose = vi.fn();
    onContextLoss = vi.fn();
  },
}));

vi.mock("@/themes", () => ({
  getXtermTheme: vi.fn(() => ({})),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  createTerminal: vi.fn().mockResolvedValue("session-1"),
  sendInput: vi.fn().mockResolvedValue(undefined),
  resizeTerminal: vi.fn().mockResolvedValue(undefined),
  closeTerminal: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/services/events", () => ({
  terminalDispatcher: {
    init: vi.fn().mockResolvedValue(undefined),
    subscribeOutput: vi.fn(() => vi.fn()),
    subscribeExit: vi.fn(() => vi.fn()),
  },
}));

vi.mock("@/services/keybindings", () => ({
  processKeyEvent: vi.fn(() => null),
  isAppShortcut: vi.fn(() => false),
  isChordPending: vi.fn(() => false),
  isShellReservedKey: vi.fn(() => false),
  getActionScope: vi.fn(() => "global"),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: vi.fn().mockResolvedValue(""),
}));

globalThis.ResizeObserver = class {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
} as unknown as typeof ResizeObserver;

const CONNECTIONS: SavedConnection[] = [
  {
    id: "c-left",
    name: "Left",
    folderId: null,
    config: { type: "local", config: { shell: "bash" } },
  },
  {
    id: "c-right",
    name: "Right",
    folderId: null,
    config: { type: "local", config: { shell: "bash" } },
  },
];

/** A saved workspace: two panes side by side, the second one focused. */
const SAVED: WorkspaceTabGroupDef[] = [
  {
    name: "Split",
    active: true,
    activePanelIndex: 1,
    layout: {
      type: "split",
      direction: "horizontal",
      children: [
        { type: "leaf", tabs: [{ connectionRef: "c-left" }] },
        { type: "leaf", tabs: [{ connectionRef: "c-right" }] },
      ],
    },
  },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  mockXtermInstances.length = 0;
  vi.mocked(createTerminal).mockClear();
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Terminal focus on show in a restored split", () => {
  it("leaves focus on the pane the workspace saved as focused", async () => {
    const [group] = buildTabGroupsFromWorkspace(SAVED, CONNECTIONS, "bash");
    const [left, right] = getAllLeaves(group.rootPanel);
    expect(group.activePanelId).toBe(right.id);
    seedLayoutState({
      tabGroups: [group],
      activeTabGroupId: group.id,
      rootPanel: group.rootPanel,
      activePanelId: group.activePanelId,
    });

    // The first pane's terminal mounts first, as in the terminal host.
    const tabs = [left.tabs[0], right.tabs[0]];
    await act(async () => {
      root.render(
        <TerminalPortalProvider>
          {tabs.map((tab) => (
            <Terminal key={tab.id} tabId={tab.id} config={tab.config} isVisible />
          ))}
        </TerminalPortalProvider>
      );
    });
    await act(async () => {
      await vi.waitFor(() => expect(createTerminal).toHaveBeenCalledTimes(2));
    });

    const [leftXterm, rightXterm] = mockXtermInstances;
    expect(leftXterm.focus).not.toHaveBeenCalled();
    expect(rightXterm.focus).toHaveBeenCalled();
    expect(getActivePanelId()).toBe(right.id);
  });

  it("still focuses a terminal shown alone in its group", async () => {
    const [group] = buildTabGroupsFromWorkspace(
      [{ name: "One", layout: { type: "leaf", tabs: [{ connectionRef: "c-left" }] } }],
      CONNECTIONS,
      "bash"
    );
    seedLayoutState({
      tabGroups: [group],
      activeTabGroupId: group.id,
      rootPanel: group.rootPanel,
      activePanelId: group.activePanelId,
    });
    const tab = getAllLeaves(group.rootPanel)[0].tabs[0];
    await act(async () => {
      root.render(
        <TerminalPortalProvider>
          <Terminal tabId={tab.id} config={tab.config} isVisible />
        </TerminalPortalProvider>
      );
    });
    expect(mockXtermInstances[0].focus).toHaveBeenCalled();
  });
});
