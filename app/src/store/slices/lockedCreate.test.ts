import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { seedLayoutState, layoutState } from "@/test/layoutState";
import { getAllLeaves } from "@/utils/panelTree";
import type { RecoveryWarning } from "@/types/connection";

/**
 * Creating in a store a newer termiHub saved is refused before its editor
 * opens (#9368): every way to create goes through these openers.
 */

function newer(fileName: string): RecoveryWarning {
  return { fileName, message: "m", details: null, kind: "newerVersion" };
}

function editorTabs(): string[] {
  return getAllLeaves(layoutState().rootPanel).flatMap((leaf) =>
    leaf.tabs.map((t) => t.contentType)
  );
}

const OPENERS = [
  [
    "connections.json",
    "connection-editor",
    () => useAppStore.getState().openConnectionEditorTab("new"),
  ],
  ["tunnels.json", "tunnel-editor", () => useAppStore.getState().openTunnelEditorTab(null)],
  [
    "embedded_servers.json",
    "server-editor",
    () => useAppStore.getState().openServerEditorTab(null),
  ],
  [
    "workspaces.json",
    "workspace-editor",
    () => useAppStore.getState().openWorkspaceEditorTab(null),
  ],
] as const;

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  seedLayoutState({
    rootPanel: { type: "leaf", id: "p1", tabs: [], activeTabId: null },
    activePanelId: "p1",
  });
  vi.restoreAllMocks();
});

describe("creating in a locked store (#9368)", () => {
  it.each(OPENERS)("refuses a new item when %s is locked, saying why", (file, _kind, open) => {
    const warn = vi.spyOn(toast, "warning").mockReturnValue(1);
    useAppStore.setState({ recoveryWarnings: [newer(file)] });
    open();
    expect(editorTabs()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    const [title, opts] = warn.mock.calls[0];
    expect(title).toMatch(/were saved by a newer termiHub$/);
    expect(opts?.glyph).toBe("blocked");
    // Its link reopens the recovery dialog.
    opts?.link?.onClick();
    expect(useAppStore.getState().recoveryDialogOpen).toBe(true);
  });

  it.each(OPENERS)("opens the editor while %s is not locked", (_file, kind, open) => {
    const warn = vi.spyOn(toast, "warning").mockReturnValue(1);
    useAppStore.setState({ recoveryWarnings: [newer("settings.json")] });
    open();
    expect(editorTabs()).toEqual([kind]);
    expect(warn).not.toHaveBeenCalled();
  });
});
