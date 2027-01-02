// ts-rs-generated DTO. Imported here so this module can both
// re-export it (below) and reference it locally in the interfaces further down.
import type { ServerType } from "./embeddedServer";
import type { CloseLossRows } from "./window";
import type { ConnectionConfig } from "./generated/ConnectionConfig";
import type { BroadcastGroup } from "./generated/BroadcastGroup";
import type { LineEnding } from "./generated/LineEnding";
import type { TerminalExitReason } from "./generated/TerminalExitReason";
import type { BroadcastScope } from "./generated/BroadcastScope";
import type { DropEdge } from "./generated/DropEdge";
import type { RunLocation } from "./generated/RunLocation";

export type SessionId = string;

export type ShellType =
  | "zsh"
  | "bash"
  | "cmd"
  | "powershell"
  /** PowerShell 7 (`pwsh`), preferred on Windows when installed (#3728). */
  | "pwsh"
  | "gitbash"
  | "fish"
  | "nushell"
  | "custom"
  | `wsl:${string}`;

export type ConnectionType =
  | "local"
  | "ssh"
  | "telnet"
  | "serial"
  | "remote"
  | "remote-session"
  | "docker"
  | (string & {});

export type TabContentType =
  | "terminal"
  | "agent-error"
  | "settings"
  | "editor"
  | "connection-editor"
  | "log-viewer"
  | "tunnel-editor"
  | "server-editor"
  | "workspace-editor"
  | "network-diagnostic"
  /**
   * The plugin detail panel — identity, extension points, permissions, and
   * state-appropriate actions for a single installed plugin (#1997). Opened from
   * the Plugins sidebar view; the tab carries a {@link PluginDetailMeta}.
   */
  | "plugin-detail"
  /**
   * A terminal-less connection (e.g. FTP, `Capabilities.terminal === false`).
   * The tab owns a live session so the sidebar file browser can route to it,
   * but renders a non-terminal placeholder body instead of an xterm terminal
   * (#1335).
   */
  | "file-browser"
  /**
   * A graphical remote-desktop connection (`Capabilities.graphical === true`,
   * e.g. VNC/RDP). Renders a protocol-agnostic `<canvas>` surface with a hover
   * toolbar and connection overlays, driven by the `remote-desktop-*` events.
   * The tab owns its own graphical session (via `remote_desktop_connect`),
   * separate from the terminal SessionManager (#1680).
   */
  | "remote-desktop"
  /**
   * The dual-pane local ↔ remote transfer view (#3558): a local and a
   * remote file pane side by side, copying between them through the transfer
   * queue. The tab carries a {@link TransferViewMeta}.
   */
  | "transfer-view";

/**
 * A terminal-less connection tab's (`file-browser`) session state, as its pane
 * reports it (#9550), in the shared connection words: `connecting` while the
 * connect runs, `connected` while its session is up, `failed` when the connect
 * failed, was aborted or timed out, `ended` after its Disconnect.
 */
export type FileBrowserTabState = "connecting" | "connected" | "failed" | "ended";

/**
 * The tab kinds whose pane owns its session instead of the store (#9550): a
 * remote desktop (#9542) and a terminal-less file browser. Their state comes
 * from what the pane reports, their menus' Disconnect and Reconnect run the
 * pane's own (`paneSessionControls`), and their close confirms say the close
 * disconnects (`paneSessionCloseCopy`).
 */
export type PaneSessionKind = Extract<TabContentType, "remote-desktop" | "file-browser">;

/**
 * Reference to a session-layer file browser backing a remote editor tab (#1557).
 *
 * The session layer ({@link https://github.com/armaxri/termiHub/issues/1335})
 * dispatches file reads/writes through `SessionManager` by session id, so any
 * connection type whose backend implements the `FileBrowser` trait (FTP, Docker,
 * agent sessions, ...) can back an editor tab. `connectionType` is carried for
 * display/diagnostics; routing only needs `sessionId`.
 */
export interface EditorSessionRef {
  sessionId: SessionId;
  connectionType: ConnectionType;
}

/**
 * Describes what an editor tab is editing.
 *
 * `isRemote` means "not on the local disk". A remote tab is backed by the
 * protocol-agnostic session layer via {@link sessionBrowser} — every
 * file-browser-capable type, including SSH since the SFTP convergence
 * (#2313 / #2422), browses and edits through it. The SFTP-specific affordances
 * (writability probes, exec capability, elevated/sudo writes, realpath,
 * download) are offered when the backing session is SFTP-backed.
 *
 * A local tab (`isRemote: false`) carries no `sessionBrowser`.
 */
export interface EditorTabMeta {
  filePath: string;
  isRemote: boolean;
  /**
   * Set when this remote editor tab is backed by the session layer. (#1557)
   */
  sessionBrowser?: EditorSessionRef;
  /**
   * Stable identity of the remote session backing this tab, used to deduplicate
   * editor tabs (#1599). The raw session id is the wrong key on its own: it
   * changes on reconnect, so keying on it would open a duplicate tab instead of
   * refreshing the existing one. This holds a value that is *stable across a
   * reconnect of the same logical connection* but *distinct between different
   * connections*:
   *
   * - Session-layer tabs → the id of the terminal tab that owns the backing
   *   session; a reconnect swaps the session id but keeps the tab.
   *
   * Undefined for local tabs (deduped on path alone) and for remote tabs whose
   * identity could not be resolved, in which case dedup falls back to
   * path + `isRemote` only (the pre-#1599 behaviour).
   */
  sessionKey?: string;
  /**
   * Unix permission string (e.g. `-rw-r--r--`) for a remote file, captured from
   * the file-browser listing when the editor was opened. Surfaced in the
   * read-only badge tooltip; `null`/absent when unknown (local files or a
   * backend that does not report permissions). (#1325)
   */
  permissions?: string | null;
  /**
   * When true, the editor is a "scratch" buffer seeded from in-memory content
   * ({@link scratchContent}) instead of being read from disk. Used e.g. to open
   * captured terminal output in an editor that is not yet saved to a file.
   * The buffer is treated as unsaved until the user saves it via Save As.
   */
  scratch?: boolean;
  /** Initial in-memory content for a {@link scratch} editor. */
  scratchContent?: string;
  /**
   * The saved connection a remote file belongs to (#7070), so a restart can
   * reopen the tab by reference. A restored remote tab has no
   * {@link sessionBrowser} yet: it waits for a connected session of this
   * connection and loads the file then.
   */
  connectionId?: string;
}

export interface ConnectionEditorMeta {
  connectionId: string;
  folderId: string | null;
  /** When set, the editor operates on an agent definition instead of a local connection or agent transport. */
  agentDefinitionId?: string;
  /** Folder on the agent to place a new definition in. */
  agentFolderId?: string | null;
  /**
   * Focus this connection field once the editor shows it — set by a failed
   * connect's **Edit connection** action (#5183). `nonce` changes on every
   * request so a repeat request refocuses an editor that is already open.
   */
  focusRequest?: ConnectionEditorFocusRequest;
  /**
   * The type and settings a new connection starts from instead of the default
   * local shell — e.g. the host a palette search named (#6685). Unsaved: the
   * editor opens dirty, as if the user had typed them.
   */
  prefill?: ConnectionEditorPrefill;
}

/**
 * The starting type and settings of a new connection's editor (#6833, #6685):
 * a connection config laid over the type's defaults, e.g. `{ host, port }`.
 */
export type ConnectionEditorPrefill = ConnectionConfig & {
  /**
   * Where a new remote agent's settings were copied from (#9470), said in its
   * editor. A copy, not a link: the agent's settings stay its own.
   */
  from?: ConnectionEditorPrefillSource;
  /**
   * The Recent entry (its dedup key) a new connection is saved from
   * (#10235): marked promoted once the connection is saved.
   */
  promotes?: string;
};

/** The source a prefilled new remote agent names in its editor (#9470). */
export interface ConnectionEditorPrefillSource {
  /** The line naming it, e.g. `From SSH connection “Build Box”`. */
  label: string;
  /** How the source reaches its host other than directly; the agent connects directly. */
  route: "jump host" | "proxy" | null;
}

/** A request to focus one field of the connection editor (#5183). */
export interface ConnectionEditorFocusRequest {
  /** The schema field key, e.g. `host`, `port`, `keyPath` or `proxyHost`. */
  field: string;
  /**
   * Keys tried in order when the form does not show `field` (#6589) — the
   * same setting under another key for this connection's form.
   */
  alternates?: readonly string[];
  /** Distinguishes repeat requests for the same field. */
  nonce: number;
}

export interface TunnelEditorMeta {
  tunnelId: string | null;
  /**
   * For a NEW tunnel (`tunnelId === null`): the SSH connection to pre-select,
   * set when the editor is opened from a connection's "SSH tunnels"
   * section. Ignored when editing an existing tunnel.
   */
  sshConnectionId?: string;
  /** For a NEW tunnel: its type, chosen in the New menu (#6028). */
  tunnelType?: "local" | "remote" | "dynamic";
  /** For a NEW tunnel: the Services folder whose menu made it; it is saved there (#9823). */
  folderId?: string;
}

/** The editor of a file server (#6028). */
export interface ServerEditorMeta {
  /** The server; `null` for a new one. */
  serverId: string | null;
  /** For a new one: its kind, chosen in the New menu. */
  serverType?: ServerType;
  /** For a new one: the server it is a copy of. */
  copyOf?: string;
  /** For a new one: the folder shared from the file browser, for this session (slice 12). */
  folder?: string;
  /** For a new one: the Services folder whose menu made it; it is saved there (#9823). */
  folderId?: string;
}

export interface WorkspaceEditorMeta {
  workspaceId: string | null;
  /**
   * Focus this settings field once the editor shows it — set by a local
   * shell's "starting directory not found" strip (#6757).
   */
  focusRequest?: WorkspaceEditorFocusRequest;
}

/** A request to focus one field or section of the workspace editor (#6757, #8545). */
export interface WorkspaceEditorFocusRequest {
  /**
   * The workspace setting `defaultWorkingDirectory`, or `importedItems`: the
   * imported commands and connections that wait for confirmation (#8545).
   */
  field: "defaultWorkingDirectory" | "importedItems";
  /** Distinguishes repeat requests for the same field. */
  nonce: number;
}

/** Which network diagnostic tool to show in a network-diagnostic tab. */
export type NetworkTool =
  | "port-scanner"
  | "ping"
  | "ping-sweep"
  | "dns-lookup"
  | "http-monitor"
  | "traceroute"
  | "wol"
  | "open-ports";

/**
 * Metadata for a dual-pane transfer-view tab (#3558). The remote pane
 * follows the terminal tab it was opened for — the tab id, not a session id, so
 * a reconnect (which swaps the session id) keeps the pane attached.
 */
export interface TransferViewMeta {
  /** The terminal tab whose session backs the remote pane; `null` = pick one. */
  remoteTabId: string | null;
  /** The directory the local pane starts in (defaults to the home directory). */
  localPath?: string;
  /** The directory the remote pane starts in (defaults to the home directory). */
  remotePath?: string;
  /**
   * The saved connection of the remote pane's session (#7071), so a restart can
   * pair the view again by reference. A restored view has no
   * {@link remoteTabId} yet: it pairs with a connected session of this
   * connection once one is up.
   */
  remoteConnectionId?: string;
}

export interface NetworkDiagnosticMeta {
  tool: NetworkTool;
  /** Pre-fill the host/hostname field with this value. */
  prefillHost?: string;
  /**
   * Pre-fill the port scanner's ports field (#6833): a saved connection's
   * port, or the port of a scan result to check again.
   */
  prefillPorts?: string;
  /** Connection ID that triggered this diagnostic (for context). */
  connectionId?: string;
  /**
   * Where this tab's tool runs (#6878), when the tab has a place of its own:
   * a tool opened from a connection saved on an agent, or from an agent
   * session's failure, runs on that agent. Absent: the tool's "Run on" choice,
   * shared by its plain tabs.
   */
  runLocation?: RunLocation;
  /**
   * The tab has run at least once (#6832): its title names the run's target and
   * a quick action never reuses it, since its results may still be wanted.
   */
  hasRun?: boolean;
  /** The tab's form holds input the user typed (#6832); a quick action never reuses it. */
  edited?: boolean;
}

/**
 * Metadata for a plugin-detail tab (#1997). Carries only the plugin id; the
 * detail panel looks the live plugin record up from the store by id, so the tab
 * always reflects the plugin's current state (enabling/disabling/uninstalling it
 * elsewhere is reflected without stale meta).
 */
export interface PluginDetailMeta {
  /** The manifest id of the plugin whose detail this tab shows. */
  pluginId: string;
}

/** Metadata for an agent-error tab shown when a workspace agent connection fails. */
export interface AgentErrorMeta {
  agentId: string;
  agentName: string;
  definitionId: string;
  definitionName: string;
  error: string;
  initialCommand?: string;
  /**
   * Set when the placeholder stands for a saved connection that was deleted
   * (#8957), not an agent: the tab opens nothing, runs no command, and offers
   * to pick another connection. `initialCommand` is kept only so a capture
   * saves the tab as it was; it is never sent.
   */
  deletedConnection?: {
    /** The saved connection id the tab referenced. */
    connectionRef: string;
    /** The tab's saved title, when it had one. */
    savedTitle?: string;
  };
}

/**
 * Line ending sent on Enter and used to normalize pasted text.
 * - `cr`   — carriage return (`\r`), classic terminal behavior
 * - `lf`   — line feed (`\n`), typical Unix
 * - `crlf` — carriage return + line feed (`\r\n`), Windows-style
 */
// Generated from the Rust settings `LineEnding` via ts-rs (#3802).
export type { LineEnding };

/**
 * Why a terminal session ended, used to tailor the disconnect overlay (#1121).
 *
 * - `clean`   — the process exited normally (exit code 0 / graceful logout).
 * - `dropped` — the process exited non-zero, or the peer/network connection
 *               was lost (unexpected termination).
 * - `killed`  — the user explicitly terminated the session (e.g. via the Open
 *               Connections panel); no "unexpected disconnect" overlay is shown.
 */
// Generated from the Rust `TerminalExitReason` via ts-rs (#3088).
export type { TerminalExitReason };

/** Details about how a terminal session ended (#1121). */
export interface TerminalExitInfo {
  /** Process exit code, or `null` when unknown (e.g. a dropped connection). */
  code: number | null;
  /** Classified cause used to branch the disconnect overlay's wording. */
  reason: TerminalExitReason;
}

/**
 * Display state for the agentless resilient-reconnect loop of one tab (#1962).
 * A serializable snapshot the disconnect overlay reads to render the countdown,
 * attempt progress, and Cancel affordance. The imperative backoff timer lives at
 * module scope in `appStore`; this holds only what the UI needs to draw.
 */
export interface TerminalAutoReconnectState {
  /**
   * Loop phase. `waiting` = counting down to the next attempt; `connecting` =
   * an attempt is in flight (the standard connection overlay takes over). The
   * overlay only renders its auto-reconnect variant while `waiting`.
   */
  phase: "waiting" | "connecting";
  /** Attempts started so far in this loop (1-based once the first attempt fires). */
  attempt: number;
  /** Maximum attempts before giving up; `0` means unbounded retry. */
  maxAttempts: number;
  /** Backoff delay of the current `waiting` window, in ms. */
  delayMs: number;
  /**
   * Wall-clock timestamp (`Date.now()`-based) the next attempt is scheduled for,
   * used by the overlay to render a live countdown. `0` while `connecting`.
   */
  nextAttemptAt: number;
  /**
   * Optional per-connection command run once in the fresh remote shell after a
   * successful automatic reconnect (#1978) — e.g. `tmux attach` / `screen -r` —
   * to recover some server-side context an agentless reconnect otherwise loses.
   * Present here (echoed from the connection config) so the overlay can surface
   * "will run `<cmd>` on reconnect" while the loop is active. Absent = nothing runs.
   */
  onReconnectCommand?: string;
  /**
   * Why the loop's last attempt failed (#5395), e.g. "A different device (USB
   * 1a86:7523) is on /dev/ttyUSB0. It was not opened." Absent before the first
   * attempt fails.
   */
  lastAttemptError?: string;
  /**
   * The port whose serial device the loop waits for (#7111), only while
   * `waiting`: the device is not there, so there is no countdown and no attempt
   * limit; the loop reopens it as soon as it is back.
   */
  waitingForDevice?: string;
}

// Per-connection terminal display options.
// Generated from the Rust `TerminalOptions` (app/src-tauri/src/connection/config.rs)
// via ts-rs. `cursorStyle`/`lineEnding` are narrowed to
// their frontend unions and `syntaxHighlighting` to `ConnectionHighlightingConfig`
// by fidelity overrides on the Rust side; the backend's forward-compat `extra`
// catch-all (#2311) is deliberately not part of the frontend type.
export type { TerminalOptions } from "./generated/TerminalOptions";

// An external connection file configured for a remote agent.
// Generated from the Rust `ExternalAgentFile` (app/src-tauri/src/terminal/backend.rs)
// via ts-rs — do not hand-edit the shape here.
export type { ExternalAgentFile } from "./generated/ExternalAgentFile";

// SSH transport configuration for a remote agent (no session details).
// Generated from the Rust `RemoteAgentConfig` (app/src-tauri/src/terminal/backend.rs)
// via ts-rs. `allowSelfUpdate` (hidden in the UI) and
// `deferred`/`updateStrategy` are retained for forward-compat + tolerant loading.
export type { RemoteAgentConfig } from "./generated/RemoteAgentConfig";

// Generic connection configuration for saved connections. The `type` field
// identifies the connection type (e.g. "ssh", "local"), and `config` holds
// type-specific settings as unstructured key-value pairs.
// Generated from the Rust `ConnectionConfig` (app/src-tauri/src/terminal/backend.rs)
// via ts-rs. Imported at the top of this module; re-exported here.
export type { ConnectionConfig };

/**
 * Which terminals a broadcast session targets. Only `"all"` is wired up by the
 * broadcast foundation (#1955); `"panel"` and `"custom"` are reserved for the
 * scope-selection follow-up (#1956).
 */
// Generated from the Rust `BroadcastScope` via ts-rs (#3088).
export type { BroadcastScope };

/**
 * A persistent, named broadcast group (#3443): a reusable set of
 * **saved connections** the user can broadcast to (or replay a macro on) without
 * re-picking a custom selection every session. Stored in `AppSettings.broadcastGroups`.
 *
 * Membership is keyed by saved-connection id — tab ids are ephemeral — so a group
 * resolves to every open terminal tab opened from one of its connections. Ad-hoc
 * tabs (local shells, spawned containers) have no saved connection and cannot be
 * group members; the picker says so rather than guessing by title.
 */
// Generated from the Rust `BroadcastGroup` (`app/src-tauri/src/connection/settings.rs`)
// via ts-rs (#3802).
export type { BroadcastGroup };

export interface TerminalTab {
  id: string;
  sessionId: SessionId | null;
  title: string;
  connectionType: ConnectionType;
  contentType: TabContentType;
  config: ConnectionConfig;
  panelId: string;
  isActive: boolean;
  editorMeta?: EditorTabMeta;
  connectionEditorMeta?: ConnectionEditorMeta;
  tunnelEditorMeta?: TunnelEditorMeta;
  serverEditorMeta?: ServerEditorMeta;
  workspaceEditorMeta?: WorkspaceEditorMeta;
  networkDiagnosticMeta?: NetworkDiagnosticMeta;
  transferViewMeta?: TransferViewMeta;
  pluginDetailMeta?: PluginDetailMeta;
  agentErrorMeta?: AgentErrorMeta;
  /** Set when this tab was launched from a workspace agentRef — enables proper workspace capture. */
  workspaceAgentRef?: { agentId: string; definitionId: string };
  /** Optional command to send after the terminal session connects. */
  initialCommand?: string;
  /**
   * When set, this tab is attached to a persistent background session.
   * Closing the tab detaches from the session (backend process keeps running)
   * rather than terminating it.
   */
  persistentConnectionId?: string;
  /**
   * Id of the saved connection this tab was opened from, when known. Threaded
   * so the on-connect workflow trigger (#1855) can match a freshly opened
   * session back to the connection it came from. Absent for local/unmanaged
   * tabs and externally spawned sessions.
   */
  connectionId?: string;
  /**
   * Set when this tab was opened from an external spawn (`termiHub spawn …`,
   * #1446) as a "new container". Spawned containers have no saved connection id;
   * this flag drives the tab's "Spawned" badge and the separate grouping in the
   * Open Connections panel.
   */
  spawned?: boolean;
  /**
   * Set on a tab hydrated into a destination window by a "move to window"
   * re-parent (#1900). Signals the {@link Terminal} to fetch and replay the
   * session's ring-buffered scrollback once, so the fresh xterm repaints
   * history. Cleared after the first (re)attach.
   */
  pendingScrollbackReplay?: boolean;
  /**
   * An imported workspace command not yet confirmed on this machine (#4434).
   * Never typed automatically: the tab shows it with a "Confirm and run"
   * prompt, and only a confirmation moves it to {@link initialCommand}-style
   * execution.
   */
  pendingImportedCommand?: string;
  /**
   * The tab opens an imported inline connection config that is not yet
   * confirmed on this machine (#4434). The tab does not connect (no session is
   * created) until the user confirms it.
   */
  pendingImportedConnection?: boolean;
  /**
   * With {@link pendingImportedConnection}: it is a saved connection that changed
   * elsewhere (a restore, an import, a synced file) since it was confirmed here
   * (#6065), not an imported inline config.
   */
  pendingConnectionChanged?: boolean;
  /**
   * A restored remote-desktop or file-browser tab waits to connect until it is
   * shown (#7057), so a restart does not open every saved session at once.
   * Cleared, and stored credentials resolved, the first time the tab shows.
   */
  connectOnShow?: boolean;
  /**
   * Pinned with "Pin tab" (#7060): the tab sits at the start of its panel's
   * strip, shows a pin instead of the close X, and Close others / Close tabs to
   * the right / Close all leave it open. Saved with the session and workspaces.
   */
  pinned?: boolean;
  /**
   * The tab's automatic title while the user has renamed it (#7929): clearing
   * the name in the inline rename restores it. Unset while the title is the
   * automatic one.
   */
  autoTitle?: string;
}

/**
 * The **non-structural** content of a {@link TerminalTab} — everything except
 * its placement in the panel tree (`panelId`, `isActive`, which are derived from
 * the layout structure). This is the shape stored in `appStore.tabContent`, the
 * flat by-id content map that backs the layout data-flow inversion (part of
 * #2283): as the layout projection region becomes authoritative for panel-tree
 * **structure**, rich tab **content** (title, config, connection metadata,
 * session id, all `*Meta` editor state, …) stays authoritative in `appStore`,
 * keyed by tab id. `panelId`/`isActive` are intentionally omitted because they
 * belong to the tree, not the content — the renderer re-derives them from the
 * projected structure when it composes the render tree.
 */
export type TabContent = Omit<TerminalTab, "panelId" | "isActive">;

/**
 * The minimal data needed to reopen a just-closed terminal tab from an
 * Undo/Reopen affordance — a fresh session is created, scrollback is not
 * restored. `null` reopen means the tab had no reconnectable config.
 */
export interface ReopenTabPayload {
  title: string;
  connectionType: ConnectionType;
  config: ConnectionConfig;
  /** The closed tab's id, to tell the toast's and the shortcut's reopen apart (#6161). */
  closedTabId?: string;
  /**
   * A tab that is not a terminal (#9149): the tab to open again, by its
   * definition (a file path, a connection, a tool), never its unsaved content.
   * Absent for a terminal tab, which opens a fresh session from `config`.
   */
  tab?: ReopenableTab;
  /** Where the tab was when it closed (#9149); it goes back there while that panel exists. */
  origin?: ReopenTabOrigin;
  /** The tab's colour (#9149). */
  color?: string;
  /** The tab was pinned (#9149). */
  pinned?: boolean;
  /**
   * The background session the tab was attached to (#10158). Closing only
   * detached it, so reopening attaches a tab to that same running session
   * instead of starting a new one.
   */
  background?: BackgroundSessionRef;
}

/**
 * A background session a closed tab was attached to (#10158): its
 * `persistentSessions` key, and for a session on a remote agent the agent and
 * the agent's connection definition it runs.
 */
export interface BackgroundSessionRef {
  connectionId: string;
  agentId?: string;
  definitionId?: string;
}

/** The place a closed tab came from (#9149). */
export interface ReopenTabOrigin {
  /** The leaf panel it was in. */
  panelId: string;
  /** Its place in that panel's strip. */
  index: number;
  /** The tab group of that panel. */
  tabGroupId?: string;
}

/** A closed non-terminal tab's content, without its id and place (#9149). */
export type ReopenableTab = Omit<TerminalTab, "id" | "panelId" | "isActive">;

/**
 * A pending confirmation before tearing down a live session by closing a tab
 * (X / middle-click), a split panel, or a whole tab group (which may also discard
 * unsaved editors). The `tab` variant carries the optional
 * {@link ReopenTabPayload} so the follow-up toast can offer Undo/Reopen. A tab
 * or group request records the `trigger` that raised it, so its "Don't ask
 * again" stops asking for that kind of close only (#5189, #5844); it defaults
 * to `"pointer"`.
 */
export type SessionCloseConfirmRequest =
  | {
      kind: "tab";
      tabId: string;
      panelId: string;
      label: string;
      reopen: ReopenTabPayload | null;
      trigger?: "pointer" | "shortcut";
      /**
       * Set when the shell reports a program running in the tab (#6751):
       * `program` is its name when known, so the dialog can say "make is still
       * running". Absent when the tab is idle or its activity is unknown.
       */
      running?: { program: string | null };
      /**
       * Set when the tab's session runs on a termiHub remote agent and its link
       * is reconnecting (#8643): the shell may still run on the agent, so the
       * dialog says closing ends it there.
       */
      agentReconnecting?: boolean;
      /**
       * Set when the tab's pane owns its live session, a remote desktop
       * (#9542) or a file browser (#9550): closing only disconnects it, so the
       * dialog says that instead of "will end its live session".
       */
      paneSession?: PaneSessionKind;
      /**
       * The upload or download running through a pane session's file route,
       * which the close stops (#9557): `uploading “x.zip” (40%)`, `3 uploads`
       * (`paneSessionTransferPhrase`). Absent when none runs.
       */
      paneTransfer?: string;
      /**
       * The automation running in the tab, which the close stops (#9028):
       * `“Deploy” (step 2 of 5)`. A running automation asks whatever the
       * close-confirm choice, as a window close with a run does.
       */
      automation?: string;
      /**
       * What happens to the tab's session when closing it ends nothing
       * (#9027, #9028); the confirm is then about the automation only.
       * `background`: a background session detaches; `desktop` / `window`:
       * another termiHub or window controls it and it keeps running there;
       * `none`: there is no session to end. Absent: closing ends a session.
       */
      keeps?: "background" | "desktop" | "window" | "none";
      /**
       * Where a background session keeps running (`keeps: "background"`,
       * #10158): the remote agent's name. Absent for a session on this
       * computer, which "keeps running in the background".
       */
      host?: string;
    }
  | {
      kind: "panel";
      panelId: string;
      liveCount: number;
      /** Of `liveCount`, the sessions with a program running (#6751). */
      runningCount?: number;
      tabCount: number;
      /**
       * The neighbour the panel can merge into instead (#6750): the dialog's
       * primary action moves the tabs there and keeps their sessions. `place`
       * names it ("Left", "Pane 2"). Absent when the panel has no neighbour.
       */
      mergeInto?: { panelId: string; place: string };
      /** Editor tabs in the panel with unsaved changes that would be discarded. */
      dirtyCount: number;
      /** Automations running in the closing tabs, which the close stops (#9028). */
      automationCount?: number;
      /** The sessions that end and the editors discarded, row by row (#9148). */
      rows?: CloseLossRows;
    }
  | {
      /** Several tabs of one panel: Close others / Close tabs to the right (#6161). */
      kind: "tabs";
      panelId: string;
      tabIds: string[];
      liveCount: number;
      /** Of `liveCount`, the sessions with a program running (#6751). */
      runningCount?: number;
      tabCount: number;
      /** Editor tabs among them with unsaved changes that would be discarded. */
      dirtyCount: number;
      /** Automations running in the closing tabs, which the close stops (#9028). */
      automationCount?: number;
      /** The sessions that end and the editors discarded, row by row (#9148). */
      rows?: CloseLossRows;
    }
  | {
      kind: "group";
      tabGroupId: string;
      label: string;
      /** Tabs in the group whose live session would end. */
      liveCount: number;
      /** Of `liveCount`, the sessions with a program running (#6751). */
      runningCount?: number;
      /** Editor tabs in the group with unsaved changes that would be discarded. */
      dirtyCount: number;
      /** Automations running in the closing tabs, which the close stops (#9028). */
      automationCount?: number;
      /** The sessions that end and the editors discarded, row by row (#9148). */
      rows?: CloseLossRows;
      trigger?: "pointer" | "shortcut";
      /**
       * The neighbouring group the tabs can move into instead (#8363), as a
       * panel close offers "Merge into …": the dialog's primary action moves
       * them there and keeps their sessions. Absent when no other group exists.
       */
      mergeInto?: { tabGroupId: string; name: string };
    }
  | {
      /** Every group but one: the chip menu's "Close other groups" (#8382). */
      kind: "groups";
      tabGroupIds: string[];
      /** The closing groups' names, in `tabGroupIds` order; the dialog names them (#8440). */
      names: string[];
      /** The group that stays; "Move tabs to …" moves the others' tabs into it. */
      keep: { tabGroupId: string; name: string };
      /** Tabs in those groups whose live session would end. */
      liveCount: number;
      /** Of `liveCount`, the sessions with a program running. */
      runningCount?: number;
      /** Editor tabs in those groups with unsaved changes that would be discarded. */
      dirtyCount: number;
      /** Automations running in the closing tabs, which the close stops (#9028). */
      automationCount?: number;
      /** The sessions that end and the editors discarded, row by row (#9148). */
      rows?: CloseLossRows;
    };

/*
 * The layout tree types below (`LeafPanel`, `SplitContainer`, `PanelNode`,
 * `TabGroup`) are deliberately hand-written, not generated (#3088): the Rust
 * twins in `crates/core/src/layout/panel_tree.rs` model a minimal three-field `Tab`
 * projection for the layout algebra, while these carry the full `TerminalTab`.
 */
export interface LeafPanel {
  type: "leaf";
  id: string;
  tabs: TerminalTab[];
  activeTabId: string | null;
}

export interface SplitContainer {
  type: "split";
  id: string;
  direction: "horizontal" | "vertical";
  children: PanelNode[];
  /** Optional percentage sizes for each child (must sum to 100, length must match children). */
  sizes?: number[];
  /** The last leaf that was focused within this subtree. Used by directional navigation. */
  lastActiveLeafId?: string;
}

export type PanelNode = LeafPanel | SplitContainer;
// Generated from the Rust `DropEdge` via ts-rs (#3088).
export type { DropEdge };

export interface LanguageInfo {
  id: string;
  name: string;
}

export interface EditorStatus {
  line: number;
  column: number;
  language: string;
  availableLanguages: LanguageInfo[];
  eol: "LF" | "CRLF";
  tabSize: number;
  insertSpaces: boolean;
  /** The encoding the file was read as (#8661), e.g. "UTF-8 with BOM". */
  encoding: string;
  /**
   * Whether saving can keep that encoding byte for byte. `false` for text that
   * is not UTF-8: the editor opens it read-only (#8661). Absent means editable.
   */
  encodingEditable?: boolean;
  /**
   * The file on disk mixes LF and CRLF and the buffer has not been converted
   * yet, so `eol` is only what a save after an edit would write (#8667).
   */
  mixedEol?: boolean;
  /** The bare file name, for "Always open *.ext as …" (#8667); absent for a scratch buffer. */
  fileName?: string;
}

/** A caret-movement direction the editor status bar reflects (Ln/Col). */
export type EditorCursorDirection = "up" | "down" | "left" | "right";

export interface EditorActions {
  setIndent: (tabSize: number, insertSpaces: boolean) => void;
  toggleEol: () => void;
  /**
   * Write every line ending as `eol` (#8667). Converts a mixed file and marks
   * the buffer dirty; absent while no editor can take it.
   */
  setEol?: (eol: "LF" | "CRLF") => void;
  setLanguage: (languageId: string) => void;
  /**
   * Move the caret one step in `direction`, `times` times, through Monaco's
   * cursor command API (not synthetic keys) — so the system-test harness can
   * drive cursor navigation deterministically on every webview. See
   * {@link import("@/components/FileEditor/editorInput").moveEditorCursor}.
   */
  moveCursor: (direction: EditorCursorDirection, times?: number) => void;
  /**
   * Open Save a copy (#10305), the same as the toolbar's "Save a copy…"; the
   * encoding menu offers it to a non-UTF-8 file. Absent while no editor can
   * take it.
   */
  saveCopy?: () => void;
}

/** A captured backend log entry (generated from the Rust `LogEntry` via ts-rs, #3088). */
export type { LogEntry } from "./generated/LogEntry";

/** A named workspace-level tab group with its own independent panel tree. */
export interface TabGroup {
  id: string;
  name: string;
  /** Optional accent color shown as a dot on the chip. */
  color?: string;
  rootPanel: PanelNode;
  activePanelId: string | null;
}
