import type { LocalProcessSwitches } from "@/utils/localProcessGate";
import type { Automation } from "@/types/generated/Automation";
import {
  blockedReasonParts,
  runBlockedReason,
  runBlockedSetting,
  type BlockingSettingCategory,
} from "@/utils/runBlocked";
import { fromStepDraft, type StepDraft } from "./automationDraft";
import { blockedText } from "@/components/Sidebar/wordMark";

/** Why the draft cannot run, and the switch that would let it. */
export interface EditorBlocked {
  /** "Blocked · <why>", in the words of the row, the picker and the palette. */
  text: string;
  /** The Settings category its "Open settings" opens; `null` when no switch helps. */
  settings: BlockingSettingCategory | null;
}

/**
 * Why running the draft would be refused, or `null`: a step of an unknown
 * kind, a "Run automation" step whose automation was deleted and whose failure
 * would stop the run (#6925), or a local process while a switch is off, of its
 * own or of an automation it runs. The words and the switch come from
 * `runBlocked.ts`, as on every other surface (#9092). A **pure** helper.
 */
export function blockedSummary(
  steps: readonly StepDraft[],
  resolve: (id: string) => Automation | undefined,
  switches: boolean | LocalProcessSwitches
): EditorBlocked | null {
  const probe = { id: "", name: "", steps: steps.map(fromStepDraft) } as Automation;
  const reason = runBlockedReason(probe, resolve, switches);
  if (reason === null) return null;
  // "Turn it on." becomes the footer's Open settings, as the row's link.
  return {
    text: blockedText(blockedReasonParts(reason).text),
    settings: runBlockedSetting(probe, resolve, switches),
  };
}
