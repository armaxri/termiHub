import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { Automation } from "@/types/generated/Automation";
import { blockedText } from "@/components/Sidebar/wordMark";
import type { PaletteEntry } from "./paletteEntry";

/** Where an open tab is, on its row: "Lab · Right panel", "Current tab". */
export function tabPlaceText({ where, current }: OpenTabPlace): string {
  return current ? (where ? `Current tab · ${where}` : "Current tab") : where;
}

/**
 * What Enter does on a connection with an open tab: "Go to open tab · Lab".
 * On the tab the user is on it only says so, as the tab's own row does: Enter
 * there changes nothing (#8737).
 */
export function openTabHint({ where, current }: OpenTabPlace): string {
  if (current) return "Current tab";
  return where ? `Go to open tab · ${where}` : "Go to open tab";
}

/**
 * What Enter on an automation does, as the row's trailing hint: "Run in bash".
 * The name leads the row and the step count is the editor's business
 * (#5519, #6700).
 */
function automationDoes(automation: Automation, terminal: string): string {
  const { steps } = automation;
  const local = steps.length > 0 && steps.every((s) => s.kind === "run-local-process");
  return local ? "Run on this computer" : `Run in ${terminal}`;
}

/**
 * An automation row's target line (#6700): why it cannot run, or what Enter
 * does and where, then a step it may stop at and whether its triggers are off.
 */
export function automationTargetText(
  entry: Extract<PaletteEntry, { kind: "automation" }>,
  runTarget: string | null,
  anyTerminal: boolean
): string {
  const does =
    entry.blocked !== null
      ? blockedText(entry.blockedShort)
      : runTarget === null
        ? anyTerminal
          ? "Run: asks where"
          : "Open a terminal first"
        : automationDoes(entry.automation, runTarget);
  const notice = entry.blocked === null && entry.notice ? ` · ${entry.notice}` : "";
  return `${does}${notice}${entry.triggersOff ? " · Triggers off" : ""}`;
}
