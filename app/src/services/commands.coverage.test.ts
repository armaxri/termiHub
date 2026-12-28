/**
 * Coverage guard for the command palette.
 *
 * `buildCommands` silently skips any keybinding action that has no runner, so a
 * newly-declared action can quietly never appear in the palette. This test makes
 * that gap loud: every declared action must either be surfaced by
 * `buildCommands()` or be listed in `PALETTE_EXCLUDED_ACTIONS` below with a
 * documented reason. Adding an action without wiring a runner — or excluding it —
 * fails here instead of shipping an invisible command.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { buildCommands } from "./commands";
import { getDefaultBindings, clearOverrides, RELEASE_CHORD_ACTION } from "./keybindings";
import { useAppStore } from "@/store/appStore";
import { registerEditorCommandTarget } from "./editorCommands";
import { registerPaneSessionControls } from "./paneSessionControls";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import { PICKER_COMMANDS } from "@/components/CommandPalette/paletteEntry";
import { remoteAgentEntries } from "@/components/CommandPalette/paletteAgentEntries";

/**
 * Make a file editor tab active, with an editor behind it: the editor's
 * commands are listed only then (#8666). Returns the unregister call.
 */
function activateEditorTab(): () => void {
  const id = useAppStore.getState().addTab("File", "local", undefined, { contentType: "editor" });
  const panel = getAllLeaves(layoutState().rootPanel).find((p) => p.tabs.some((t) => t.id === id))!;
  useAppStore.getState().setActiveTab(id, panel.id);
  return registerEditorCommandTarget({
    tabId: id,
    getDomNode: () => null,
    isSuperseded: () => false,
    runMonacoCommand: () => {},
    save: () => {},
    revert: () => {},
    revertUnavailableReason: () => null,
  });
}

/** Make a connected remote desktop, whose toolbar offers every action, the active tab (#9545). */
function activateRemoteDesktopTab(): () => void {
  const id = useAppStore
    .getState()
    .addTab("Desk", "local", undefined, { contentType: "remote-desktop" });
  const panel = getAllLeaves(layoutState().rootPanel).find((p) => p.tabs.some((t) => t.id === id))!;
  useAppStore.getState().setActiveTab(id, panel.id);
  const noop = () => {};
  return registerPaneSessionControls(id, {
    disconnect: noop,
    reconnect: noop,
    toolbar: () => ({
      sendCtrlAltDel: noop,
      sendWindowsKey: noop,
      toggleClipboard: noop,
      toggleFiles: noop,
      filesUnavailableReason: null,
      scaleModes: ["fit", "pixel", "match"],
      setScaleMode: noop,
      toggleFullscreen: noop,
    }),
  });
}

/**
 * Keybinding actions deliberately left out of the command palette, with the
 * reason each is excluded. Any *other* action lacking a runner is a genuine gap
 * (a surfaced shortcut the palette silently drops), so adding an action without
 * wiring a runner — or listing it here — fails this test.
 *
 * - `command-palette` — opens the palette itself; a self-referential entry is
 *   pointless inside the palette.
 * - `release-remote-desktop-keyboard` — the remote-desktop release chord
 *   (#4524) is read directly by the focused canvas; running it from the
 *   palette is meaningless because opening the palette already left the canvas.
 * - `focus-next-region` / `focus-prev-region` and their `-anywhere` variants —
 *   F6 / Ctrl+F6 landmark cycling (#4773)
 *   moves focus relative to the currently focused region; from the palette,
 *   focus sits in the palette dialog and is restored on close, so there is no
 *   region to move from.
 * - `show-shortcuts-outside-terminal` — the bare-F1 companion of
 *   `show-shortcuts` (#5194); the palette already lists "Keyboard Shortcuts".
 * - `edit-file-browser-path` — edits the path of the focused file browser or
 *   transfer pane (#5540); from the palette, focus sits in the palette dialog.
 * - `file-browser-back` / `file-browser-forward` — Back / Forward of the
 *   focused file browser or transfer pane (#7101), for the same reason.
 * - `file-browser-undo` — undoes the last move or rename of the focused file
 *   browser or transfer pane (#9600), for the same reason.
 *
 * The clipboard actions (`copy` / `paste` / `select-all`) are surfaced through
 * `CONTEXT_COMMANDS`, which routes them to the focused terminal via the
 * terminal command bridge.
 */
const PALETTE_EXCLUDED_ACTIONS: ReadonlySet<string> = new Set([
  "command-palette",
  RELEASE_CHORD_ACTION,
  "focus-next-region",
  "focus-prev-region",
  "focus-next-region-anywhere",
  "focus-prev-region-anywhere",
  "show-shortcuts-outside-terminal",
  "edit-file-browser-path",
  "file-browser-back",
  "file-browser-forward",
  "file-browser-undo",
]);

/**
 * Palette commands listed only while their state holds (#9478): each keeps its
 * binding, and its own test covers when the palette lists it.
 *
 * - `review-plugin-updates` — while a plugin update waits (commands.pluginUpdates.test).
 * - `leave-workspace` — while a workspace is active (commands.leaveWorkspace.test).
 */
const LISTED_WHILE_STATE_HOLDS: ReadonlySet<string> = new Set([
  "review-plugin-updates",
  "leave-workspace",
]);

/** The palette's fixed remote agent commands, from its Remote agents rows (#9777). */
function remoteAgentCommandIds(): string[] {
  return remoteAgentEntries({
    remoteAgents: [],
    agentCandidates: [],
    setupPhases: {},
    desktopVersion: null,
  }).map((e) => e.key.replace(/^command:/, ""));
}

describe("command palette action coverage", () => {
  beforeEach(() => {
    clearOverrides();
    useAppStore.setState({ ...useAppStore.getInitialState() });
  });

  it("surfaces every declared action except the documented exclusions", () => {
    // "Lock passwords" shows in master password mode only (#7141).
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    const unregister = activateEditorTab();
    // The palette's own pickers (#9478) and New remote agent… (#9777) are its
    // own rows, not buildCommands'.
    const surfaced = new Set([
      ...buildCommands().map((c) => c.id),
      ...Object.keys(PICKER_COMMANDS),
      ...remoteAgentCommandIds(),
    ]);
    unregister();
    const unregisterDesktop = activateRemoteDesktopTab();
    for (const c of buildCommands()) surfaced.add(c.id);
    unregisterDesktop();
    const missing = getDefaultBindings()
      .map((b) => b.action)
      .filter(
        (action) =>
          !surfaced.has(action) &&
          !PALETTE_EXCLUDED_ACTIONS.has(action) &&
          !LISTED_WHILE_STATE_HOLDS.has(action)
      );
    expect(missing).toEqual([]);
  });

  it("keeps every excluded action genuinely runnerless (no stale exclusions)", () => {
    const surfaced = new Set(buildCommands().map((c) => c.id));
    for (const action of PALETTE_EXCLUDED_ACTIONS) {
      expect(surfaced.has(action)).toBe(false);
    }
  });
});
