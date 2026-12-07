import type { AutomationTrigger } from "@/types/generated/AutomationTrigger";
import type { TerminalTab } from "@/types/terminal";

/**
 * The terminal "Save and run" types into (#6700). An automation that answers
 * output runs where that output shows: the active terminal when it is one of
 * the watched connections, else the first open terminal of one, and only
 * without one the active terminal, as the row's Run does. `null` without a
 * terminal to run in: the run picker asks where.
 */
export function saveRunTarget(
  tabs: readonly TerminalTab[],
  active: TerminalTab | null,
  triggers: readonly AutomationTrigger[]
): TerminalTab | null {
  const activeTerminal = active?.contentType === "terminal" ? active : null;
  const watched = new Set(
    triggers.flatMap((trigger) => (trigger.kind === "on-output-match" ? trigger.connectionIds : []))
  );
  if (watched.size === 0) return activeTerminal;
  const isWatched = (tab: TerminalTab) =>
    tab.contentType === "terminal" && !!tab.connectionId && watched.has(tab.connectionId);
  if (activeTerminal && isWatched(activeTerminal)) return activeTerminal;
  return tabs.find(isWatched) ?? activeTerminal;
}
