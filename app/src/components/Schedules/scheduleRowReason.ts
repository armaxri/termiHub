import type { RowReason } from "@/components/Sidebar/RowReasonLine";
import { t, tf } from "@/i18n/catalog";
import { editStepLabel } from "@/store/slices/automationRunActions";
import type { ScheduleView } from "@/types/schedule";
import { blockedReasonParts } from "@/utils/runBlocked";
import { lastRunAttention, lastRunText, summarizeAttempt } from "./scheduleStatus";

/**
 * A next step of a schedule row's reason line (#9551): choose another
 * connection, open its editor, or show its runs in the History.
 */
export type ScheduleReasonStepId = "repair" | "edit" | "history";

/** Which state the reason line speaks for: the mark it explains. */
export type ScheduleReasonKind = "blocked" | "failed" | "notRun";

/** What a schedule row says under it. */
export interface ScheduleRowReason extends RowReason<ScheduleReasonStepId> {
  kind: ScheduleReasonKind;
}

/** What {@link scheduleRowReason} reads. */
export interface ScheduleRowReasonInput {
  schedule: ScheduleView;
  /** Why it cannot run ("Blocked · …"), or `null`. */
  blocked: string | null;
  /** Choosing another connection would let it run. */
  repairable: boolean;
}

/**
 * The reason line under a schedule row (#9551), the shared `RowReasonLine` of
 * automations, services, agents, monitors and plugins: why it cannot run, why
 * its last run failed, or that it did not (fully) run, readable without
 * hovering, with the step that fixes it first. In the automation row's words
 * (#9304). `null` for a healthy row and a running one.
 *
 * - **Blocked**: the reason, and Choose a connection when its connections are
 *   gone, else Edit.
 * - **Failed**: "Last run failed. …", then Edit and History.
 * - **Not run** (skipped, missed, left some out): how its last run ended, then
 *   History.
 */
export function scheduleRowReason({
  schedule: s,
  blocked,
  repairable,
}: ScheduleRowReasonInput): ScheduleRowReason | null {
  if (s.running) return null;
  const history = { id: "history" as const, label: t("automation.reason.history") };
  const edit = { id: "edit" as const, label: editStepLabel() };
  if (blocked !== null) {
    return {
      kind: "blocked",
      text: blockedReasonParts(blocked).text,
      steps: [repairable ? { id: "repair", label: t("schedule.repair") } : edit],
      tone: "warning",
    };
  }
  const attention = lastRunAttention(s);
  if (!attention || !s.lastResult) return null;
  const last = summarizeAttempt(s.lastResult);
  if (attention === "error") {
    return {
      kind: "failed",
      text: last.reason
        ? tf("automation.reason.failed", { reason: last.reason })
        : t("automation.reason.failedBare"),
      steps: [edit, history],
      tone: "error",
    };
  }
  return { kind: "notRun", text: lastRunText(last), steps: [history], tone: "warning" };
}
