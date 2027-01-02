import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { Automation } from "@/types/generated/Automation";
import { formatComboForDisplay } from "@/services/keybindings";
import type { CommandWayOn } from "@/services/contextCommands";
import { tf } from "@/i18n/catalog";
import { disabledReason, type PaletteEntry } from "./paletteEntry";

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
 * Why a row cannot run, in the words its reason slot shows (#9091): an
 * automation's few words, else the entry's {@link disabledReason}. Every kind
 * of row (command, broadcast, automation, agent) says it there, through the
 * shared blocked mark, so "off, and why" has one look. Undefined while it can
 * run.
 */
export function rowBlockedReason(entry: PaletteEntry): string | undefined {
  if (entry.kind === "automation" && entry.blocked !== null) {
    return entry.blockedShort ?? entry.blocked;
  }
  return disabledReason(entry);
}

/**
 * An automation row's target line (#6700): what Enter does and where, then a
 * step it may stop at and whether its triggers are off. Why one cannot run is
 * said in the reason slot, as every row says it (#9091), not here.
 */
export function automationTargetText(
  entry: Extract<PaletteEntry, { kind: "automation" }>,
  runTarget: string | null,
  anyTerminal: boolean
): string {
  const triggersOff = entry.triggersOff ? "Triggers off" : "";
  if (entry.blocked !== null) return triggersOff;
  const does =
    runTarget === null
      ? anyTerminal
        ? "Run: asks where"
        : "Open a terminal first"
      : automationDoes(entry.automation, runTarget);
  const notice = entry.notice ? ` · ${entry.notice}` : "";
  return `${does}${notice}${triggersOff ? ` · ${triggersOff}` : ""}`;
}

/**
 * What Enter does on a blocked row with a known fix (#10258), at its end and
 * to a screen reader: "Enter: open settings".
 */
export function wayOnHint({ label }: CommandWayOn): string {
  const action = /^[A-Z][a-z]/.test(label) ? label[0].toLowerCase() + label.slice(1) : label;
  return tf("palette.wayOn", { key: formatComboForDisplay({ key: "Enter" }), action });
}
