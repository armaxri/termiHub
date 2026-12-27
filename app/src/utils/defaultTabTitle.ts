/**
 * Default titles for shell tabs the user opens without a saved connection
 * (#5829). Every such tab used to read "Terminal" (local) or "Shell: /bin/bash"
 * (agent), so several open tabs, and the "Closed …" reopen toast, could not be
 * told apart. A local tab is named after its shell and numbered when that name
 * is taken (`Zsh`, `Zsh 2`); an agent tab names the agent (`pi · Bash`). The
 * shell's name comes from `shellDisplayName`, the same function the status bar
 * and every picker use (#8045), so a tab never reads `zsh` next to a `Zsh` chip.
 *
 * A title is only chosen when the tab opens. A tab the user renamed keeps its
 * name; nothing here ever renames an open tab.
 */

import { shellDisplayName } from "@/utils/shellLabels";

/** Separator between an agent's name and the shell it runs. */
export const AGENT_TAB_SEPARATOR = " · ";

/** Title of an agent shell tab when neither the agent nor the shell has a name. */
const GENERIC_AGENT_SHELL = "Shell";

/**
 * Title of a shell tab on a remote agent: `<agent name> · <shell>`, the shell
 * named by {@link shellDisplayName} like every other surface (#8045).
 */
export function agentShellTabTitle(agentName: string, shell: string | null | undefined): string {
  const name = agentName.trim();
  const shellName = shell?.trim() ? shellDisplayName(shell) : "";
  if (name && shellName) return `${name}${AGENT_TAB_SEPARATOR}${shellName}`;
  return name || shellName || GENERIC_AGENT_SHELL;
}

/**
 * `base` when no open tab carries it, else `base N` with the smallest free
 * `N ≥ 2`. A closed tab frees its number again.
 */
export function numberedTabTitle(base: string, takenTitles: Iterable<string>): string {
  const taken = new Set(takenTitles);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * The short name of a serial port, as a tab title shows it: the last part of
 * its device path (`/dev/ttyUSB0` → `ttyUSB0`, `\\.\COM10` → `COM10`).
 */
export function serialPortShortName(port: string): string {
  const trimmed = port.trim();
  const parts = trimmed.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

/**
 * Title of a serial tab on a remote agent (#9469): `<agent name> · ttyUSB0`,
 * the same pattern as {@link agentShellTabTitle}, so two agents' serial tabs
 * can be told apart.
 */
export function agentSerialTabTitle(agentName: string, port: string): string {
  const name = agentName.trim();
  const portName = serialPortShortName(port);
  if (name && portName) return `${name}${AGENT_TAB_SEPARATOR}${portName}`;
  return name || portName || "Serial";
}
