import {
  Activity,
  ArchiveRestore,
  Asterisk,
  BellRing,
  Bug,
  ChartColumn,
  ChevronsRight,
  CircleArrowUp,
  CircleSmall,
  ClipboardType,
  Code,
  CopyPlus,
  CopySlash,
  CornerLeftUp,
  FileArchive,
  FileClock,
  Files,
  HeartCrack,
  LayoutList,
  Maximize2,
  Minimize2,
  Link2Off,
  MonitorCloud,
  OctagonX,
  PanelBottom,
  Play,
  Plug,
  RadioTower,
  RefreshCw,
  RotateCcw,
  SaveAll,
  ShieldEllipsis,
  ShieldQuestionMark,
  Signal,
  Stethoscope,
  Trash2,
  TriangleAlert,
  Unplug,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { StopIcon } from "@/components/ui/StopIcon";

/**
 * Glyphs for app-wide meanings that are not a connection type (#8078, #8089).
 * One glyph means one thing: a connection-type glyph (`TYPE_ICONS` in
 * `connectionIcons.tsx`) is reserved for its type, so the generic meanings
 * below draw their own glyph from this map rather than importing one.
 *
 * - `terminal`: a terminal pane or the terminal itself (Settings ▸ Terminal,
 *   "New terminal", "Show terminal", a process that exited, "cd the terminal
 *   here", "Install in terminal"). Never the SSH framed `>_` or the
 *   local-shell `>_`.
 * - `command`: a palette command that has no glyph of its own.
 * - `commandLine`: a command line sent to or run in a shell (the automation
 *   "Send command" step, a workflow run's command).
 * - `service`: a service, i.e. an SSH tunnel or a file server (the Services
 *   view, its status-bar indicator, palette entries and service rows). Never
 *   the agent's server glyph.
 * - `host`: a remote host that is not an agent (an SSH host to import or
 *   onboard, a jump host, a hop on the connection path, a remote filesystem).
 * - `ping`: the pulse, for Ping only (the network tool, its tab, its quick
 *   action, "Ping this host" and a failed connect's "Ping host") (#8177).
 * - `networkTools`: the Network tools view: its activity-bar entry, a row
 *   menu's "Network tools" submenu and a tool tab that has no glyph of its own.
 * - `openConnections`: "Open connections", the overview of every live session,
 *   in the gear menu, the Services "…", the palette and the overview itself.
 * - `serviceActivity`: a service's Activity, what it did and who used it.
 * - `hostStats`: a host's live system stats (CPU, memory, disk): the status
 *   bar's host item, Settings ▸ Monitoring and the overview's Monitoring section.
 * - `failure`: something failed (a service that did not start, a failed run, a
 *   monitor that is down, a broken plugin): the crossed octagon, a stop sign,
 *   so its outline differs from the warning's triangle and the held-back
 *   mark's "no" circle. A sidebar row draws it through `failureMark()` (#8206).
 * - `warning`: something wants a look but did not fail (a running service's
 *   risk, a run that did not happen, an overdue check): the triangle. A row
 *   draws it through `warningMark()`, so a warning never differs from a
 *   failure by its colour alone (WCAG 1.4.1).
 * - `stop`: stopping or aborting something, and the state it leaves (#8245):
 *   Stop, Abort, Stop reconnecting, cancelling a transfer, "Connection
 *   aborted", a stopped or cancelled run, "Will be stopped". It is the solid
 *   square of `StopIcon`, the one Stop icon (#8163), so it is neither the
 *   failure's octagon, the warning's triangle nor the Blocked "no" sign
 *   (`BLOCKED_GLYPH`, held back until you change something). A stopped state
 *   is the user's choice, not a fault: it takes a neutral tone, never amber.
 * - `connect`: Connect, the play triangle, wherever it is offered: a saved
 *   connection's, a favorite's and a recent session's row action and menu
 *   item, an offline agent's row action and menu item, the agent setup tab's
 *   next step, a network tool's "Connect agent", "Quick connect…" and a
 *   stopped persistent session's "Start session" (the same deed), and
 *   launching a workspace (its row action and menu item). Never the plug.
 * - `keepsRunning`: the plug, for a session that keeps running in the
 *   background after its tab or window goes (the restore prompt, the close
 *   window dialog's "detach" outcome). Never Connect, a serial line or an
 *   SSH hop.
 * - `automation`: the bolt, for Automations only: the activity bar, an
 *   automation's row, menu and triggers, the editor's trigger steps, a run
 *   started by a trigger and the palette's automation entries. Never Quick
 *   connect, Retry now (the `retry` glyph) or Wake.
 * - `retry`: Retry, trying a failed thing again, wherever it is offered: a
 *   failed connect's Retry and Retry now, a lost session's Retry, a crashed
 *   panel or region, a file that did not load or save, a transfer, a service,
 *   a plugin that failed to start, monitoring and its process list, a remote
 *   desktop's file list and a file browser's listing. It is the refresh glyph,
 *   the circling arrows that Refresh and Reconnect draw too, as both are the
 *   same deed (fetch or connect again). Never the counter-clockwise arrow,
 *   which means Restart, Reset to default, Reload or Run again.
 * - `updateSaved`: Update, saving the current state over a saved item that
 *   already exists (#8546): the workspace toolbar's Update "name", which
 *   overwrites the active workspace with the open tabs. Never Retry (the
 *   `retry` glyph) or Save as new (the plain save glyph).
 * - `disconnect`: the unplug, for Disconnect and the state it leaves: a
 *   terminal tab's "Disconnect", an agent's Disconnect, Open connections'
 *   agent Disconnect, a remote desktop toolbar's Disconnect, a tab that was
 *   disconnected, a session the user ended ("Session ended" by you, in a
 *   terminal and a remote desktop alike) and the automation trigger "On
 *   disconnect". Never the log-out arrow, and never the power glyph, which
 *   means switching something on or off (Shut down agent…, Wake, a plugin or
 *   a schedule). A dropped link or a session lost with it is not Disconnect:
 *   it draws the terminal's session-end icon for a dropped link
 *   (`SESSION_END_ICONS.link`), in a terminal and a file editor alike.
 * - `connectionGone`: the broken link, for a connection that was deleted but
 *   is still named somewhere (an automation's trigger or a schedule's
 *   targets, and a schedule blocked until another connection is chosen).
 *   Never Disconnect or a dropped link.
 *
 * - `upFolder`: Up, going to the parent folder of a file listing: the sidebar
 *   file browser's and each transfer-view pane's Up (#5624, #8315). Never the
 *   straight up arrow, which the transfer queue draws for an upload.
 * - `copyName`: Copy name, putting an entry's name on the clipboard as text: a
 *   file row's menu in the sidebar file browser and each transfer pane (#8394).
 *   Never the plain copy glyph, which means copying the file or item itself
 *   (Copy, Ctrl+C, to paste as a file).
 * - `copyPath`: Copy path, putting a path on the clipboard as text: a file
 *   row's menu, a listing's "…" menu, the path bar's button, the folded
 *   breadcrumb's menu and Settings' data folder (#8394). The copy glyph with a
 *   slash, so it differs from Copy (the file) and from Copy name.
 * - `duplicate`: making a copy of an item as a new item (#8419): Duplicate in
 *   every row menu (`DuplicateMenuItem`), and a file's "Copy to…" (a copy in
 *   another folder). The copy glyph with a plus, so it differs from Copy
 *   (putting something on the clipboard, a service's Copy address beside it).
 * - `clearData`: clearing or forgetting data termiHub keeps (#8405): Clear
 *   session history, Clear network tool history, Forget all host keys, Forget
 *   host, revoking a remembered fingerprint, and every other Settings ▸ Stored
 *   data action. Settings draws it through `ClearDataButton`, so the same
 *   action has one look on every page that offers it.
 *
 * - `newOutput`: a tab that is not shown printed output since it was last
 *   shown (#8360): the small dot beside its title, in a neutral tone, on the
 *   strip, the tab list and the palette's open-tab rows. Never "connected"
 *   (the large filled disc) or an editor's unsaved changes.
 * - `terminalBell`: a terminal rang its bell (BEL) while its tab was not shown
 *   (#8360): the ringing bell, so it is not the status bar's plain bell
 *   ("Recent notifications").
 * - `unsavedChanges`: an editor tab holds changes not yet saved (#8442): the
 *   asterisk after its title, where a terminal tab draws its activity mark, so
 *   a tab has one mark position. Never a dot: the new-output mark is the dot,
 *   and the two read alike side by side on the strip.
 *
 * - `ctrlAltDel`: sending Ctrl+Alt+Del to a remote desktop (#8477), the
 *   secure attention keys that open the remote's security screen: the remote
 *   desktop toolbar's button and its "More actions" entry. The shield with
 *   dots, so it is not the keyboard, which the toolbar's keyboard chip draws
 *   for where the keystrokes go.
 *
 * - `unverifiedIdentity`: an identity nobody has checked yet (#8844): the
 *   title of a first-contact trust prompt (an SSH host key or an RDP
 *   certificate that is not yet trusted) and the plugin catalog's "Signature
 *   not checked". The shield with a question mark, in
 *   the normal text tone, so it is neither the checked shield, which means
 *   trusted (the status bar's "host key trusted"), nor the warning shield of a
 *   changed identity.
 *
 * - `restoreBackup`: restoring a termiHub backup file (#8537): the start
 *   screen's and the palette's "Restore from backup…" and Settings ▸ Backup &
 *   restore's "Restore…". The archive with an arrow, so it is not the import
 *   glyph, which "Import from another tool…" draws beside it.
 *
 * - `update`: updating something to a newer version, and an update that is
 *   available (#8521): an agent row's "Update agent…" action, its version
 *   badge, the agent update strip, the Update agent dialog's Update button,
 *   and a plugin's update notice and Update button. The circled up arrow, so
 *   it is not the straight up arrow, which means an upload or "Move up".
 *
 * - `runningSessions`: the list of an agent's running sessions (#8522): a
 *   connected agent's "Running sessions…" menu item. A list, so it is not the
 *   shell `>_` that "New shell session" draws beside it, nor the tree list
 *   that the status bar's "View processes" draws.
 *
 * - `reportProblem`: Report a problem…, the hub that helps file a bug report
 *   (#8573): the gear menu, Settings ▸ General and About, the palette, the
 *   crash screens and the crash report viewer. The bug, so it is not the
 *   warning's triangle.
 * - `exportDiagnostics`: Export diagnostics…, saving the redacted logs and
 *   crash reports as a zip (#8573): the gear menu, Settings ▸ General, the
 *   palette, the crash screens, the crash report viewer and Report a problem.
 * - `crashReports`: an agent's crash reports (#9170): a connected agent's
 *   "Crash reports…" menu item and palette command. The cracked heart, so it
 *   is not the bug of Report a problem… nor the archive of Export diagnostics….
 * - `runAgain`: Run again, running a past run once more (#8585): a past
 *   automation run's "Run again…" in its History details and its row menu,
 *   and a past network-tool run's Re-run. The counter-clockwise arrow, so it
 *   is not Connect's play triangle nor Retry's circling arrows. The arrow also
 *   means Restart, Reset to default and Reload, which import it directly.
 * - `maximizePanel`: Maximize panel, one tab over the whole window (#8864):
 *   the terminal toolbar's "…" menu, the tab and terminal menus and the
 *   palette. The outward arrows, so it is not a split or a window glyph.
 * - `restorePanel`: Restore panel, leaving the maximized view (#8864): the
 *   maximized view's Restore button and the menus' "Restore panel". The
 *   inward arrows, never the close X: restoring keeps the tab and its session.
 * - `remoteDesktopFiles`: a remote desktop's Files, sending files to and from
 *   the desktop over its file route (#9769): the toolbar's Files button and the
 *   palette's "Files" command. Never the open folder, which means the File
 *   browser (the Files popover's "Browse remote files…" draws it).
 *
 * `meaningIcons.guard.test.ts` fails when a production file imports a
 * connection-type glyph for anything but its type, when two meanings share a
 * glyph, or when a file other than this map imports one of the action glyphs
 * above (#8177): a surface takes it from here, so it means the one thing.
 */
export const MEANING_ICONS = {
  terminal: PanelBottom,
  command: ChevronsRight,
  commandLine: Code,
  service: RadioTower,
  host: MonitorCloud,
  ping: Activity,
  networkTools: Stethoscope,
  openConnections: Signal,
  serviceActivity: FileClock,
  hostStats: ChartColumn,
  failure: OctagonX,
  warning: TriangleAlert,
  stop: StopIcon,
  connect: Play,
  keepsRunning: Plug,
  automation: Zap,
  retry: RefreshCw,
  updateSaved: SaveAll,
  disconnect: Unplug,
  connectionGone: Link2Off,
  upFolder: CornerLeftUp,
  newOutput: CircleSmall,
  terminalBell: BellRing,
  unsavedChanges: Asterisk,
  copyName: ClipboardType,
  copyPath: CopySlash,
  clearData: Trash2,
  duplicate: CopyPlus,
  ctrlAltDel: ShieldEllipsis,
  unverifiedIdentity: ShieldQuestionMark,
  restoreBackup: ArchiveRestore,
  update: CircleArrowUp,
  runningSessions: LayoutList,
  reportProblem: Bug,
  exportDiagnostics: FileArchive,
  crashReports: HeartCrack,
  runAgain: RotateCcw,
  maximizePanel: Maximize2,
  restorePanel: Minimize2,
  remoteDesktopFiles: Files,
} as const satisfies Record<string, LucideIcon>;

/** A key of {@link MEANING_ICONS}. */
export type IconMeaning = keyof typeof MEANING_ICONS;

/**
 * The class that gives a meaning glyph its meaning's tone (#8238): the
 * failure octagon red (`--color-error`), the warning triangle amber
 * (`--color-warning`), as `docs/design-system.md` describes. A banner keeps its
 * text in `--text-primary` for contrast (#5740), so a glyph that sits in one
 * must carry this class rather than inherit the text colour:
 * `<MEANING_ICONS.failure className={MEANING_TONE_CLASS.failure} />`. The rules
 * live in `components/ui/ui.css`; `meaningIcons.guard.test.ts` fails when a
 * banner's failure or warning glyph is drawn without it.
 */
export const MEANING_TONE_CLASS = {
  failure: "ui-meaning-tone--failure",
  warning: "ui-meaning-tone--warning",
} as const satisfies Partial<Record<IconMeaning, string>>;
