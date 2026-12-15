/**
 * A saved connection's line ending reaches its tab (#7110). The connection
 * editor's Terminal ▸ Line ending is copied into the tab's terminal options,
 * which the terminal pushes to the session; before, only the font and cursor
 * options were, so the per-connection ending was never applied.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { flushMacrotask } from "@/test/flushAsync";

import type { PanelNode, TerminalTab } from "@/types/terminal";
import { installLayoutHarness } from "@/test/layoutRegionTestHarness";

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

import { useAppStore } from "./appStore";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { buildLayoutSnapshot, ensureLayoutRegionClient, reseedLayoutRegion } from "./layoutBridge";

const SSH = { type: "ssh", config: { host: "h", username: "u" } } as TerminalTab["config"];

function tab(id: string, connectionId?: string): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: connectionId ? `conn ${connectionId}` : `Tab ${id}`,
    connectionType: "ssh",
    contentType: "terminal",
    config: SSH,
    panelId: "a",
    isActive: id === "t1",
    ...(connectionId ? { connectionId } : {}),
  };
}

function leafTree(tabs: TerminalTab[]): PanelNode {
  return { type: "leaf", id: "a", tabs, activeTabId: "t1" };
}

async function flush(): Promise<void> {
  await flushMacrotask();
  await flushMacrotask();
}

function tabContentOf(tabs: TerminalTab[]) {
  return Object.fromEntries(
    tabs.map(({ panelId: _p, isActive: _a, ...content }) => [content.id, content])
  );
}

async function seed(tabs: TerminalTab[]): Promise<void> {
  const root = leafTree(tabs);
  useAppStore.setState(useAppStore.getInitialState());
  seedLayoutState({ rootPanel: root, activePanelId: "a", tabContent: tabContentOf(tabs) });
  const s = layoutState();
  reseedLayoutRegion(buildLayoutSnapshot(s.tabGroups, s.activeTabGroupId, root, "a"));
  await flush();
}

let teardown: () => void;

beforeEach(async () => {
  ({ teardown } = installLayoutHarness());
  await ensureLayoutRegionClient();
});

afterEach(() => teardown());

describe("addTab terminal options (#7110)", () => {
  it("carries the connection's line ending into the tab", async () => {
    await seed([tab("t1")]);
    const id = useAppStore.getState().addTab("board", "serial", undefined, {
      panelId: "a",
      terminalOptions: { lineEnding: "crlf", fontSize: 14 },
    });
    expect(useAppStore.getState().tabTerminalOptions[id]).toEqual({
      lineEnding: "crlf",
      fontSize: 14,
    });
  });

  it("leaves the ending unset when the connection follows the global default", async () => {
    await seed([tab("t1")]);
    const id = useAppStore.getState().addTab("board", "serial", undefined, {
      panelId: "a",
      terminalOptions: { fontSize: 14 },
    });
    expect(useAppStore.getState().tabTerminalOptions[id]?.lineEnding).toBeUndefined();
  });
});
