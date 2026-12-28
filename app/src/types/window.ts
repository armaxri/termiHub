/**
 * Multi-window foundation types (#1900, epic #1899).
 *
 * termiHub can host multiple native windows and move a live session tab between
 * them without tearing down the backend session. These types describe the
 * frontend seam the backend `session_id → owning_window` ownership map and the
 * tab hand-off queue expose. See
 * `docs/architecture/frontend.md#multiple-windows`.
 */

import type { ServerType } from "@/types/embeddedServer";
import type { TunnelConfig } from "@/types/tunnel";
import type {
  AgentErrorMeta,
  ConnectionConfig,
  ConnectionEditorMeta,
  EditorTabMeta,
  NetworkDiagnosticMeta,
  PluginDetailMeta,
  TabContentType,
  TerminalOptions,
  TransferViewMeta,
  ServerEditorMeta,
  TunnelEditorMeta,
  WorkspaceEditorMeta,
} from "@/types/terminal";
import type { WorkspaceTabGroupDef } from "@/types/workspace";
import type { WindowInfo } from "./generated/WindowInfo";

/** Runtime label of the primary application window. */
export const MAIN_WINDOW_LABEL = "main";

/**
 * A native window known to the app, for the window picker (#1901/#1902).
 * `tabCount` is `null`/absent until the window reports one (#1910). Generated
 * from `app/src-tauri/src/commands/window.rs` via ts-rs (#3088).
 */
export type { WindowInfo };

/**
 * The subset of a `TerminalTab` view-model carried across a native-window
 * boundary during a re-parent.
 *
 * Placement (`panelId`, `isActive`) is deliberately excluded — it is re-assigned
 * by the destination window's store when the tab is hydrated. `sessionId` is the
 * anchor: the backend session keyed by it keeps running, so the destination
 * re-attaches to the same live session rather than starting a new one.
 */
export interface HandoffTab {
  sessionId: string | null;
  title: string;
  connectionType: string;
  contentType: TabContentType;
  config: ConnectionConfig;
  initialCommand?: string;
  /** A held imported command (#4434); stays held in the destination window. */
  pendingImportedCommand?: string;
  /** Held on an unconfirmed imported inline config (#4434); stays held. */
  pendingImportedConnection?: boolean;
  /** A held saved connection that changed elsewhere (#6065); stays held. */
  pendingConnectionChanged?: boolean;
  persistentConnectionId?: string;
  connectionId?: string;
  spawned?: boolean;
  /** The tab was pinned (#7060); it stays pinned, first in its new strip. */
  pinned?: boolean;
  /**
   * The tab's terminal options (`appStore.tabTerminalOptions`, #7132): font,
   * line ending, log to file, syntax highlighting. They stay with the tab.
   */
  terminalOptions?: TerminalOptions;
  /** A moved file editor's metadata (#4412). */
  editorMeta?: EditorTabMeta;
  /**
   * The moved file editor's unsaved buffer text (#4412). The destination loads
   * the file as usual and then shows this text instead. An unsaved scratch
   * buffer travels in `editorMeta.scratchContent` instead.
   */
  editorBuffer?: string;
  /** The moved editor held unsaved changes; the destination marks it dirty. */
  editorDirty?: boolean;
  /**
   * The metadata a moved non-session tab needs to reopen in the destination
   * window (#4501): which connection, tunnel, workspace, plugin or diagnostic
   * tool it shows. A form editor's unsaved values travel in `formDraft`.
   */
  connectionEditorMeta?: ConnectionEditorMeta;
  tunnelEditorMeta?: TunnelEditorMeta;
  serverEditorMeta?: ServerEditorMeta;
  workspaceEditorMeta?: WorkspaceEditorMeta;
  networkDiagnosticMeta?: NetworkDiagnosticMeta;
  pluginDetailMeta?: PluginDetailMeta;
  agentErrorMeta?: AgentErrorMeta;
  /** The agent definition a workspace-restored agent tab points at. */
  workspaceAgentRef?: { agentId: string; definitionId: string };
  /**
   * A moved form editor's unsaved values (#4500), restored into the editor in
   * the destination window, which stays dirty. Never holds a typed secret:
   * secret fields travel empty (see `app/src/utils/formDraftSecrets.ts`).
   */
  formDraft?: FormDraftSnapshot;
  /**
   * A moved transfer view's panes (#4751). `remoteTabId` names the paired
   * terminal by its id in the source window; the destination rewrites it to
   * that terminal's new id when both moved in the same batch, and to `null`
   * (an unpaired view) otherwise.
   */
  transferViewMeta?: TransferViewMeta;
  /**
   * The tab's id in the source window (#4751), so the destination can map it
   * to the id it mints for the moved tab. Set only on the records of a
   * whole-window move, together with {@link moveBatchId}.
   */
  sourceTabId?: string;
  /**
   * Identifies one whole-window move (#4751). The destination maps source tab
   * ids to new ids per batch, so a transfer view only pairs with a terminal
   * that moved with it.
   */
  moveBatchId?: string;
  /**
   * The tab group a whole-group move carries (#8697). Every record of the move
   * holds it, so the destination rebuilds the group with its name, color and
   * split layout however its records drain. Absent on every other move, and on
   * records from before #8697: those land in the destination's active group.
   */
  moveGroup?: HandoffGroup;
}

/**
 * One node of a moved tab group's split layout (#8697): a split, or a panel
 * that names its tabs by their ids in the source window (`sourceTabId`).
 */
export type HandoffGroupPanel =
  | {
      type: "leaf";
      /** The panel's tabs in strip order, by source tab id. */
      tabIds: string[];
      /** The source id of the tab the panel showed. */
      activeTabId: string | null;
      /** The panel was the group's focused one. */
      active?: boolean;
    }
  | {
      type: "split";
      direction: "horizontal" | "vertical";
      children: HandoffGroupPanel[];
      /** Percentage sizes per child, as in `SplitContainer.sizes`. */
      sizes?: number[];
    };

/** A tab group moved to another window as a whole (#8697). */
export interface HandoffGroup {
  /**
   * Identifies the group move. A Retry of the tabs that did not move reuses it,
   * so they join the group the first ones built.
   */
  key: string;
  name: string;
  color?: string;
  layout: HandoffGroupPanel;
}

/**
 * The form editors that can hand their unsaved draft to another window: the
 * connection, tunnel and workspace editors (#4500) and the Settings panel (#4758).
 */
export type FormDraftKind =
  | "connection-editor"
  | "tunnel-editor"
  | "server-editor"
  | "workspace-editor"
  | "settings";

/**
 * A snapshot of one form editor's unsaved draft at the moment it is read
 * (#4500). Secrets typed into the form never appear in `values`: the editor
 * clears them before returning the snapshot and names them in
 * `clearedSecrets`, so the user can be told to type them again.
 */
export interface FormDraftSnapshot {
  /** Which editor the draft belongs to; a draft only restores into the same kind. */
  kind: FormDraftKind;
  /** The editor's form values, JSON-serialisable, without secrets. */
  values: Record<string, unknown>;
  /** User-facing labels of the non-empty secret fields left out of `values`. */
  clearedSecrets?: string[];
}

/**
 * A serialized tab hand-off, queued by the backend for a destination window to
 * drain on boot or on a `window-handoff` nudge. The `tab` payload is opaque to
 * the backend (`serde_json::Value`).
 */
export interface TabHandoffRecord {
  tab: HandoffTab;
}

/**
 * Where a "move tab to window" targets: a brand-new window, or an existing one
 * addressed by its label. The command/menu UI that picks the target is #1901;
 * the foundation only provides the store action and the seam.
 */
/**
 * A point in this window's viewport (CSS pixels): where a dragged tab was
 * released (#7059). The backend turns it into screen coordinates.
 */
export interface ClientPoint {
  x: number;
  y: number;
}

/**
 * Where "Move to window" sends a tab. A new window opens under `at` when it
 * is given (a tab torn off at that point, #7059), otherwise where the OS puts it.
 */
export type MoveWindowTarget =
  | { kind: "new"; at?: ClientPoint }
  | { kind: "existing"; label: string };

/**
 * One window's captured layout slice, reported to the backend aggregation
 * authority and read back when the main window assembles the full multi-window
 * last-session / workspace document (#1925). See
 * `app/src/utils/windowPersistence.ts`. Generated from `app/src-tauri/src/window/mod.rs`
 * via ts-rs (#3088).
 */
export type { WindowLayoutReport } from "./generated/WindowLayoutReport";

/**
 * The tab groups a restore-spawned secondary window hydrates on boot (#1925).
 *
 * A multi-window restore spawns one native window per saved secondary window and
 * seeds each with its assigned groups via the backend pending-restore queue; the
 * new window drains this payload (`take_pending_window_restore`) and rebuilds its
 * layout from it, exactly as the main window rebuilds its own on restore.
 */
export interface WindowRestorePayload {
  tabGroups: WorkspaceTabGroupDef[];
  /**
   * Set when a workspace launch seeds the window (#9800), so it opens the
   * groups the way the launching window does. Absent on a last-session restore.
   */
  launch?: WindowLaunchContext;
}

/**
 * What a workspace launch's preparation (`prepareWorkspaceLaunch`) hands to a
 * window it seeds (#9800). It carries no secrets: the window resolves the
 * stored ones itself, from the store the launch already unlocked.
 */
export interface WindowLaunchContext {
  /** The agents the launch connected; their tabs open live, not as errors. */
  connectedAgentIds: string[];
  /** The launched workspace's name: the window's summary names it (#9799). */
  workspaceName: string;
}

/**
 * What would happen to one live session owned by a window being closed (#1903):
 * a persistent/agent session `detach`es (its backend process keeps running and
 * can be re-attached later), while a non-persistent one would be `terminate`d.
 */
export type WindowCloseOutcome = "detach" | "terminate";

/**
 * One live session owned by a closing window, with the outcome its close would
 * have — the per-session row rendered in the detach-vs-terminate decision
 * dialog (#1903).
 */
export interface WindowCloseSessionRow {
  /** Owning tab id (used to detach/move the exact tab). */
  tabId: string;
  /**
   * The live backend session id, or `null` while the tab's connection is still
   * starting (#5112).
   */
  sessionId: string | null;
  /**
   * Set when the tab's connection is still starting (`create_connection` in
   * flight, #5112): the close ends it, and a connection that finishes starting
   * after the close was confirmed is closed at once.
   */
  starting?: boolean;
  /** Tab title, for display. */
  title: string;
  /** Connection type (`local`, `ssh`, `serial`, …), for display/icon. */
  connectionType: string;
  /** The tab's content type, for the row icon. */
  contentType: TabContentType;
  /** Whether this session detaches (survives) or would be terminated. */
  outcome: WindowCloseOutcome;
  /**
   * What runs in a session the close would end (#6805), from its shell's OSC
   * 133 marks or the local foreground probe (#6804): a program (`running`,
   * by name when known), the shell at its prompt (`idle`), or `unknown`.
   * Absent for a session that detaches and for a connection still starting.
   */
  activity?: WindowCloseSessionActivity;
  /**
   * The upload or download running through a remote desktop's or file
   * browser's file route, which the close stops (#9557): `uploading “x.zip”
   * (40%)` (`paneSessionTransferPhrase`). Absent when none runs.
   */
  paneTransfer?: string;
}

/** What runs in a session a window close would end (#6805). */
export type WindowCloseSessionActivity =
  | { state: "running"; program: string | null }
  | { state: "idle" }
  | { state: "unknown" };

/** An automation that is running in the window. */
export interface WindowCloseRun {
  key: string;
  name: string;
  tabTitle: string;
  /** It waits for the user there. */
  waiting?: boolean;
}

/** A service that quitting stops (#6028, slice 11). */
export interface WindowCloseService {
  key: string;
  name: string;
  /** Its kind, for the glyph its rows draw everywhere (#8502). */
  type?: TunnelConfig["tunnelType"]["type"] | ServerType;
  /** A chained hop (#2597): it draws the link, as in Open connections. */
  hop?: boolean;
  /** Connections open now. */
  open: number;
  /** The agent it runs on, when it does. */
  agent?: string;
}

/**
 * A pending close-with-live-tabs decision (#1903). Raised only when at least one
 * owned session would actually be lost (a non-persistent `terminate`); an empty
 * or all-persistent window closes without a dialog.
 */
export interface WindowCloseRequest {
  /** The live sessions owned by the window being closed, and their outcomes. */
  sessions: WindowCloseSessionRow[];
  /** Other open windows this window's tabs could be moved to (excludes self). */
  otherWindows: WindowInfo[];
  /**
   * Editor tabs with unsaved changes that closing the window would discard.
   * Absent or empty when no editor is dirty.
   */
  dirtyEditors?: WindowCloseDirtyEditor[];
  /**
   * The window's other tabs: no live session and no unsaved changes, such as
   * a saved file editor, Settings or the log viewer (#4501). Each says whether
   * "Move tabs" reopens it in the destination window; the rest close with the
   * window. Absent or empty when there are none.
   */
  otherTabs?: WindowCloseOtherTab[];
  /**
   * What closing would drop of a recording (#5818): its terminal's title and how
   * many keys it holds. Absent when none runs and none waits to be saved.
   */
  recording?: WindowCloseRecording;
  /** The automations this window runs, which stop with it (#6026). */
  runs?: WindowCloseRun[];
  /**
   * The services that stop with the app (#6028), only when one has connections
   * open right now. Absent otherwise.
   */
  services?: WindowCloseService[];
  /**
   * Why the dialog is up (#4296). `"close"` (the default when absent) closes
   * this window; `"quit"` answers an app-wide quit (Cmd+Q / menu Quit), which
   * the backend completes once every window agreed, so moving tabs to another
   * window is not offered. A restart termiHub starts (#8569) is answered the
   * same way as a quit, worded for that restart.
   */
  mode?: "close" | QuitReason;
}

/**
 * What another window would lose to a quit (#9150): it sends this to the window
 * that leads the quit, which lists it under that window's heading in its one
 * "Quit termiHub?" dialog instead of the other window raising its own.
 */
export interface QuitWindowLosses {
  /** The window that would lose it (`main`, `win-2`). */
  label: string;
  /** That window's losses, as its own quit dialog would have listed them. */
  request: WindowCloseRequest;
}

/**
 * A restart termiHub starts itself (#8569): "Restart to update", "Restore and
 * restart" and "Undo and restart". Each asks every window first, as a quit does.
 */
export type AppRestartReason =
  | "restartToUpdate"
  | "restoreAndRestart"
  | "undoRestoreAndRestart"
  | "restartToRecover";

/** Why every window is asked to agree (#8569): an app quit, or a restart. */
export type QuitReason = "quit" | AppRestartReason;

/** A recording listed in the window-close decision dialog (#5818). */
export interface WindowCloseRecording {
  tabTitle: string;
  keys: number;
}

/** One unsaved editor tab listed in the window-close decision dialog. */
export interface WindowCloseDirtyEditor {
  tabId: string;
  title: string;
  /**
   * Whether "Move tabs" can carry this editor's unsaved state to another
   * window: a file editor's buffer (#4412), or a connection, tunnel or
   * workspace editor's or the Settings panel's form draft (#4500, #4758). An
   * editor whose state cannot be read (it is not mounted) blocks the move until
   * saved or discarded. Absent means not movable.
   */
  movable?: boolean;
  /**
   * Labels of the secrets typed into this form editor that do not move with it
   * (#4500): the editor reopens in the other window with them empty, and the
   * dialog asks the user to type them again there. Absent when there are none.
   */
  clearedSecrets?: string[];
}

/**
 * What a close would lose, row by row (#9148): the sessions it ends and the
 * unsaved editors it discards. Every close dialog draws these rows with the
 * shared loss list, so the loss reads the same whichever way the close began.
 */
export interface CloseLossRows {
  sessions: WindowCloseSessionRow[];
  editors: WindowCloseDirtyEditor[];
}

/** One tab without a session or unsaved changes in a closing window (#4501). */
export interface WindowCloseOtherTab {
  tabId: string;
  title: string;
  contentType: TabContentType;
  /** Whether "Move tabs" reopens this tab in the destination window. */
  movable: boolean;
  /**
   * A transfer view whose paired terminal does not move (#4751): it reopens
   * in the destination window unpaired, with its local pane intact.
   */
  unpaired?: boolean;
}

/**
 * The one name every surface gives a window (#8681): `main` → "Main window",
 * `win-N` → "Window N" (secondary windows are numbered from 2, so the second
 * window is "Window 2"); anything else falls back to its raw label so an
 * unexpected label is still addressable. Sentence case, per the copy style.
 * `@/utils/windowPicker` re-exports it for the picker surfaces.
 */
export function windowDisplayName(label: string): string {
  if (label === MAIN_WINDOW_LABEL) return "Main window";
  const match = /^win-(\d+)$/.exec(label);
  return match ? `Window ${match[1]}` : label;
}
