import { findStoppingMissingCallee, reachesLocalProcess } from "@/services/automationRunner";
import { localProcessSwitchOff, type LocalProcessSwitches } from "@/utils/localProcessGate";
import type { Automation } from "@/types/generated/Automation";
import { fromStepDraft, visitStepDrafts, type StepDraft } from "./automationDraft";
import { blockedText } from "@/components/Sidebar/wordMark";
import { isKnownStepKind } from "./stepMeta";

/**
 * Why running the draft would be refused, in a few words, or `null`: a
 * step of an unknown kind, a "Run automation" step whose automation was deleted
 * and whose failure would stop the run (#6925), or a local process while the
 * switch is off, of its own or of an automation it runs. A **pure** helper.
 */
export function blockedSummary(
  steps: readonly StepDraft[],
  resolve: (id: string) => Automation | undefined,
  switches: boolean | LocalProcessSwitches
): string | null {
  let unknown = false;
  visitStepDrafts(steps, ({ step }) => {
    if (!isKnownStepKind(step.kind)) unknown = true;
  });
  if (unknown) return blockedText("it has a step this version does not know.");
  const probe = { id: "", name: "", steps: steps.map(fromStepDraft) } as Automation;
  const missing = findStoppingMissingCallee(probe, resolve);
  if (missing) {
    return missing.automation === probe.name
      ? blockedText(`step ${missing.stepIndex + 1} runs an automation that was deleted.`)
      : blockedText(
          `step ${missing.stepIndex + 1} runs “${missing.automation}”, which runs an automation that was deleted.`
        );
  }
  // Either switch keeps it from running (#6178).
  if (localProcessSwitchOff(switches) === null) return null;
  return reachesLocalProcess(probe, resolve)
    ? blockedText("local programs are switched off.")
    : null;
}
