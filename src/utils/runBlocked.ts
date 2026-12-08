/**
 * Why an automation cannot run here at all (#6026), whatever starts it. The row,
 * the palette and the menus say so instead of offering Run; the run itself is
 * refused elsewhere (`automationRunner`, `localProcessRefusal`). All **pure**.
 */
import {
  findStoppingMissingCallee,
  findUnknownStep,
  missingCalleeReason,
  unknownStepReason,
  visitSteps,
} from "@/services/automationRunner";
import { t, tf } from "@/i18n/catalog";
import type { Automation } from "@/types/generated/Automation";
import { EXPERIMENTAL_SETTING_PATH } from "@/utils/experimentalSetting";
import {
  LOCAL_PROGRAMS_SETTING_PATH,
  localProcessBlockedReason,
  localProcessSwitchOff,
  type LocalProcessSwitches,
} from "@/utils/localProcessGate";

/** Finds an automation by id. */
export type ResolveAutomation = (id: string) => Automation | undefined;

/** Why `automation` cannot run, as a sentence that says what to do; `null` when it can. */
export function runBlockedReason(
  automation: Automation,
  resolve: ResolveAutomation,
  switches: boolean | LocalProcessSwitches
): string | null {
  const unknown = findUnknownStep(automation, resolve);
  if (unknown) return unknownStepReason(automation, unknown);
  // A deleted automation the run would stop at: refused before step 1 (#6925).
  const missing = findStoppingMissingCallee(automation, resolve);
  if (missing) return missingCalleeReason(automation, missing);
  if (localProcessBlockedReason(automation, resolve, switches) === null) return null;
  // Which switch it waits for (#6178): experimental features, then local programs.
  return localProcessSwitchOff(switches) === "experimental"
    ? tf("automation.blocked.localProcess", { path: EXPERIMENTAL_SETTING_PATH })
    : `${tf("automation.blocked.localPrograms", { path: LOCAL_PROGRAMS_SETTING_PATH })} ${t("automation.blocked.turnOn")}`;
}

/** A reason of {@link runBlockedReason} split into its words and the switch it asks for. */
export interface BlockedReasonParts {
  /** The reason up to its action, with its own full stop. */
  text: string;
  /** The action's words ("Turn it on."), shown as a link; `null` when it has none. */
  action: string | null;
}

/**
 * Splits off the "Turn it on." that ends a local-programs reason (#6492), so a
 * row can show it as a link to Settings ▸ Local programs like its other actions. Any
 * other reason comes back whole, without an action.
 */
export function blockedReasonParts(reason: string): BlockedReasonParts {
  const action = t("automation.blocked.turnOn");
  return reason.endsWith(` ${action}`)
    ? { text: reason.slice(0, reason.length - action.length - 1), action }
    : { text: reason, action: null };
}

/** The same in a few words: "needs a newer termiHub". */
export function runBlockedShort(
  automation: Automation,
  resolve: ResolveAutomation,
  switches: boolean | LocalProcessSwitches
): string | null {
  if (findUnknownStep(automation, resolve)) return t("automation.blockedShort.unknown");
  if (findStoppingMissingCallee(automation, resolve)) {
    return t("automation.blockedShort.missingCallee");
  }
  if (localProcessBlockedReason(automation, resolve, switches) === null) return null;
  return localProcessSwitchOff(switches) === "experimental"
    ? t("automation.blockedShort.local")
    : t("automation.blockedShort.localPrograms");
}

/**
 * The 1-based top-level step of `automation` that runs an automation the library
 * does not hold, or chooses none; `null` when there is none (live review files-2).
 * Its row keeps saying so, with "Choose one", until the step is fixed. When that
 * step would stop the run, the run is refused as well ({@link runBlockedReason},
 * #6925); when it is tolerated (continue on error) or sits in a branch, it runs.
 */
export function missingCalleeStep(
  automation: Automation,
  resolve: ResolveAutomation
): number | null {
  for (const [index, step] of automation.steps.entries()) {
    let missing = false;
    visitSteps([step], (inner) => {
      if (inner.kind === "run-automation" && !resolve(inner.automationId)) missing = true;
    });
    if (missing) return index + 1;
  }
  return null;
}

/**
 * Whether what keeps `automation` from running is a deleted automation one of its
 * steps runs (#6925). Its row then says "Cannot run" and shows the missing step
 * with its "Choose one" instead of repeating the reason. A **pure** helper.
 */
export function blockedByMissingCallee(
  automation: Automation,
  resolve: ResolveAutomation
): boolean {
  if (findUnknownStep(automation, resolve) !== null) return false;
  const missing = findStoppingMissingCallee(automation, resolve);
  // The row names the first such step; it stands in only when that is this one.
  return missing !== null && missingCalleeStep(automation, resolve) === missing.stepIndex + 1;
}
