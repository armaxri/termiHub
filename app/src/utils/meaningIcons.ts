import {
  Activity,
  ChartColumn,
  ChevronsRight,
  Code,
  FileClock,
  MonitorCloud,
  OctagonX,
  PanelBottom,
  RadioTower,
  Signal,
  Stethoscope,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";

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
} as const satisfies Record<string, LucideIcon>;

/** A key of {@link MEANING_ICONS}. */
export type IconMeaning = keyof typeof MEANING_ICONS;
