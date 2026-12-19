import {
  Activity,
  ChartColumn,
  ChevronsRight,
  Code,
  FileClock,
  MonitorCloud,
  PanelBottom,
  RadioTower,
  Signal,
  Stethoscope,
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
} as const satisfies Record<string, LucideIcon>;

/** A key of {@link MEANING_ICONS}. */
export type IconMeaning = keyof typeof MEANING_ICONS;
