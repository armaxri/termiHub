import {
  ChevronsRight,
  Code,
  MonitorCloud,
  PanelBottom,
  RadioTower,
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
 *
 * `meaningIcons.guard.test.ts` fails when a production file
 * imports a connection-type glyph for anything but its type.
 */
export const MEANING_ICONS = {
  terminal: PanelBottom,
  command: ChevronsRight,
  commandLine: Code,
  service: RadioTower,
  host: MonitorCloud,
} as const satisfies Record<string, LucideIcon>;

/** A key of {@link MEANING_ICONS}. */
export type IconMeaning = keyof typeof MEANING_ICONS;
