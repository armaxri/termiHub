import type { RowReason, RowReasonStep } from "@/components/Sidebar/RowReasonLine";
import { t, tf } from "@/i18n/catalog";
import {
  editStepLabel,
  failedRunChoice,
  type FailedStep,
} from "@/store/slices/automationRunActions";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { blockedReasonParts, type BlockingSettingCategory } from "@/utils/runBlocked";
import { failedStepOf, historyRunWays } from "./historyFormat";
import { describeFailedRun } from "./runFailureText";

/**
 * A next step of an automation row's reason line (#9304): open the setting
 * that blocks it, run it again, open its editor (at a step), or show its runs
 * in the History.
 */
export type AutomationReasonStepId = "openSettings" | "again" | "edit" | "history";

/** Which state the reason line speaks for: the mark it explains. */
export type AutomationReasonKind = "blocked" | "failed" | "attention";

/** What an automation row says under it, and the step Edit opens on. */
export interface AutomationRowReason extends RowReason<AutomationReasonStepId> {
  kind: AutomationReasonKind;
  /** The step "Edit step N" opens the editor on; none for a plain Edit. */
  editStep?: FailedStep;
}

/** What {@link automationRowReason} reads. */
export interface AutomationRowReasonInput {
  automation: Automation;
  /** It runs now: a live row says nothing under it. */
  running: boolean;
  /** Why it cannot run at all ({@link import("@/utils/runBlocked").runBlockedReason}); `null` when it can. */
  blocked: string | null;
  /** The Settings category of the switch that blocks it; `null` when none does. */
  blockingSetting: BlockingSettingCategory | null;
  /** The run behind its Failed mark; `undefined` when it shows none. */
  failedRun?: AutomationRun;
  /** What needs a look (imported in part, a deleted callee); empty without. */
  attention: string;
  /** The 1-based top-level step that runs a deleted automation, if any. */
  calleeStep: number | null;
}

/**
 * The reason line under an automation row (#9304), the shared `RowReasonLine`
 * of services, agents, monitors and plugins: why it cannot run, why its last
 * run failed, or what needs a look, readable without hovering, with the step
 * that fixes it first. `null` for a healthy row and a running one: it stays
 * one line (#8097).
 *
 * - **Blocked**: the reason, and the step that frees it: the switch in
 *   Settings (Local programs, or General for experimental features), or its
 *   editor for a step it cannot run. It
 *   comes first: running a held-back automation again cannot help.
 * - **Failed**: the failure's words ({@link describeFailedRun}) with the ways
 *   on its toast and History offer ({@link failedRunChoice},
 *   {@link historyRunWays}, #9303): Run again… or its editor at the failed
 *   step first, "Edit step N" too when changing the step can help as well,
 *   then the History.
 * - **Imported in part / a deleted callee**: what needs a look, and Edit.
 */
export function automationRowReason({
  automation,
  running,
  blocked,
  blockingSetting,
  failedRun,
  attention,
  calleeStep,
}: AutomationRowReasonInput): AutomationRowReason | null {
  if (running) return null;
  type Step = RowReasonStep<AutomationReasonStepId>;

  if (blocked !== null) {
    // A switch blocks it: the step opens it. Anything else is fixed in a step.
    const step: Step =
      blockingSetting !== null
        ? { id: "openSettings", label: t("automation.reason.openSettings") }
        : { id: "edit", label: editStepLabel() };
    const { text } = blockedReasonParts(blocked);
    return { kind: "blocked", text, steps: [step], tone: "warning" };
  }

  if (failedRun) {
    const words = describeFailedRun(failedRun);
    const { fixInStep } = failedRunChoice([words]);
    const editStep = failedStepOf(failedRun, automation);
    const edit: Step = { id: "edit", label: editStepLabel(editStep) };
    const lead: Step =
      historyRunWays(failedRun)[0] === "again"
        ? { id: "again", label: t("automation.reason.runAgain") }
        : edit;
    const steps: Step[] = [lead];
    // As the toast: changing the step can help too, so "Edit step N" follows.
    if (lead.id === "again" && fixInStep && editStep) steps.push(edit);
    steps.push({ id: "history", label: t("automation.reason.history") });
    return {
      kind: "failed",
      text: words?.reason
        ? tf("automation.reason.failed", { reason: words.reason })
        : t("automation.reason.failedBare"),
      steps,
      tone: "error",
      ...(editStep ? { editStep } : {}),
    };
  }

  if (attention) {
    // A deleted callee is fixed in its step, which the editor opens on.
    const editStep = calleeStep !== null ? { path: String(calleeStep - 1) } : undefined;
    return {
      kind: "attention",
      text: attention,
      steps: [{ id: "edit", label: editStepLabel(editStep) }],
      tone: "warning",
      ...(editStep ? { editStep } : {}),
    };
  }
  return null;
}
