/**
 * The state of a status-bar session chip (#9387): every session chip (SSH,
 * serial, telnet, local shell / WSL / Docker, remote desktop) says in words
 * when its session is not live, with the word its tab's mark uses, so the bar
 * never shows a dropped, waiting or ended session's facts as if it were live,
 * and never says it by colour alone (WCAG 1.4.1).
 */

import { STATUS_LABELS } from "@/components/Terminal/tabStatusIcons";
import type { TabMark, TabStatus } from "@/utils/tabStatus";

/** The marks of a session that is live: its chip shows its facts alone. */
const LIVE_STATUSES: ReadonlySet<TabStatus> = new Set<TabStatus>([
  "connected",
  // Live, only its shell has not reached its first prompt yet (#5891).
  "starting",
  // Runs but does not work: a service tab's state, never a session chip's.
  "degraded",
]);

/**
 * The word a session chip appends while its tab is not live, from the tab's
 * mark ({@link import("@/utils/tabStatus").deriveTabMark}): the mark's name
 * ("Reconnecting", "Waiting for <device>", "Session lost") or its status's
 * word ("Connection failed", "Session ended", "Process exited").
 * `undefined` while the session is live or has no mark.
 */
export function sessionChipStateWord(mark: TabMark | undefined): string | undefined {
  if (!mark || LIVE_STATUSES.has(mark.status)) return undefined;
  return mark.label ?? STATUS_LABELS[mark.status];
}

/** A session chip's visible label and tooltip, with its state when down. */
export interface SessionChipWithState {
  /** `<facts> · <state>` while down, the facts alone while live. */
  label: string;
  /** The state first, on its own line, while down. */
  tooltip: string;
  /** The session is not live: the chip greys (`status-bar__item--down`). */
  down: boolean;
}

/** The separator between a chip's facts and its state, as the chips use. */
const SEPARATOR = " · ";

/**
 * A session chip's label and tooltip with its state word (#9387): the one
 * suffix every session chip shows while its session is down.
 */
export function withSessionChipState(
  chip: { label: string; tooltip: string },
  state: string | undefined
): SessionChipWithState {
  if (!state) return { label: chip.label, tooltip: chip.tooltip, down: false };
  return {
    label: `${chip.label}${SEPARATOR}${state}`,
    tooltip: `${state}\n${chip.tooltip}`,
    down: true,
  };
}

/** The class a down session chip adds, so it greys as well as says so. */
export function sessionChipDownClass(down: boolean): string {
  return down ? " status-bar__item--down" : "";
}
