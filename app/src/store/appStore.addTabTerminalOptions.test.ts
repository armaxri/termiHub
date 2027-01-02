/**
 * A saved connection's terminal options reach its tab (#7132). Before, `addTab`
 * copied only the font, scrollback, cursor and (since #7110) line-ending
 * options, so a connection's Log to file, log timestamps, line height and
 * syntax-highlighting override were silently ignored.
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

const sessionLoggingStart = vi.fn((..._args: unknown[]) => Promise.resolve());
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  sessionLoggingStart: (...args: unknown[]) => sessionLoggingStart(...args),
}));

import { useAppStore } from "./appStore";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { buildLayoutSnapshot, ensureLayoutRegionClient, reseedLayoutRegion } from "./layoutBridge";
import { pushSessionLogging } from "@/components/Terminal/sessionAutoLogging";

const SSH = { type: "ssh", config: { host: "h", username: "u" } } as TerminalTab["config"];
const HIGHLIGHTING = { override: "always-off" as const, additionalRules: [] };

function tab(id: string): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `Tab ${id}`,
    connectionType: "ssh",
    contentType: "terminal",
    config: SSH,
    panelId: "a",
    isActive: true,
  };
}

async function flush(): Promise<void> {
  await flushMacrotask();
  await flushMacrotask();
}

async function seed(): Promise<void> {
  const t = tab("t1");
  const root: PanelNode = { type: "leaf", id: "a", tabs: [t], activeTabId: "t1" };
  const { panelId: _p, isActive: _a, ...content } = t;
  useAppStore.setState(useAppStore.getInitialState());
  seedLayoutState({ rootPanel: root, activePanelId: "a", tabContent: { t1: content } });
  const s = layoutState();
  reseedLayoutRegion(buildLayoutSnapshot(s.tabGroups, s.activeTabGroupId, root, "a"));
  await flush();
}

let teardown: () => void;

beforeEach(async () => {
  ({ teardown } = installLayoutHarness());
  await ensureLayoutRegionClient();
  sessionLoggingStart.mockClear();
});

afterEach(() => teardown());

describe("addTab terminal options (#7132)", () => {
  it("carries log to file, timestamps, line height and syntax highlighting into the tab", async () => {
    await seed();
    const id = useAppStore.getState().addTab("server", "ssh", SSH, {
      panelId: "a",
      terminalOptions: {
        logToFile: true,
        logTimestamps: true,
        lineHeight: 1.3,
        syntaxHighlighting: HIGHLIGHTING,
      },
    });
    expect(useAppStore.getState().tabTerminalOptions[id]).toEqual({
      logToFile: true,
      logTimestamps: true,
      lineHeight: 1.3,
      syntaxHighlighting: HIGHLIGHTING,
    });
  });

  it("keeps horizontal scrolling and color in their own per-tab maps", async () => {
    await seed();
    const id = useAppStore.getState().addTab("server", "ssh", SSH, {
      panelId: "a",
      terminalOptions: { horizontalScrolling: true, color: "#00ff00", logToFile: true },
    });
    const s = useAppStore.getState();
    expect(s.tabTerminalOptions[id]).toEqual({ logToFile: true });
    expect(s.tabHorizontalScrolling[id]).toBe(true);
    expect(s.tabColors[id]).toBe("#00ff00");
  });
});

describe("session logging auto-start (#1960, #7132)", () => {
  it("starts logging, with timestamps, for a connection with Log to file on", async () => {
    await seed();
    const id = useAppStore.getState().addTab("server", "ssh", SSH, {
      panelId: "a",
      terminalOptions: { logToFile: true, logTimestamps: true },
    });
    await pushSessionLogging(id, "sess-new");
    expect(sessionLoggingStart).toHaveBeenCalledWith("sess-new", undefined, true, "server");
  });

  it("does not start logging for a connection with Log to file off", async () => {
    await seed();
    const id = useAppStore.getState().addTab("server", "ssh", SSH, {
      panelId: "a",
      terminalOptions: { logToFile: false, fontSize: 13 },
    });
    await pushSessionLogging(id, "sess-new");
    expect(sessionLoggingStart).not.toHaveBeenCalled();
  });
});
