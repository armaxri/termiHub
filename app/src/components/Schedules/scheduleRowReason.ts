import type { RowReason } from "@/components/Sidebar/RowReasonLine";
import { t, tf } from "@/i18n/catalog";
import { editStepLabel } from "@/store/slices/automationRunActions";
import type { ScheduleView } from "@/types/schedule";
import { blockedReasonParts } from "@/utils/runBlocked";
import { lastRunAttention, lastRunText, summarizeAttempt } from "./scheduleStatus";

/**
 * A next step of a schedule row's reason line (#9551): choose another
 * connection, open its editor, ask to run it now (#10265), or show its runs in
 * the History.
 */
export type ScheduleReasonStepId = "repair" | "edit" | "runNow" | "history";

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
 * - **Failed**: "Last run failed. …", then Edit, Run now… and History: the
 *   cause is often outside termiHub, so running it again is a real next step
 *   (#10265).
 * - **Not run** (skipped, missed, left some out): how its last run ended, then
 *   Run now… and History (#10265).
 *
 * Run now… is the row menu's item, in its words: it opens the same confirm
 * (`ScheduleRunNow`), so nothing runs unasked. A blocked row cannot run, so
 * its line never offers it, as its menu item is off then.
 */
export function scheduleRowReason({
  schedule: s,
  blocked,
  repairable,
}: ScheduleRowReasonInput): ScheduleRowReason | null {
  if (s.running) return null;
  const history = { id: "history" as const, label: t("automation.reason.history") };
  const edit = { id: "edit" as const, label: editStepLabel() };
  const runNow = { id: "runNow" as const, label: t("schedule.menu.runNow") };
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
      steps: [edit, runNow, history],
      tone: "error",
    };
  }
  return { kind: "notRun", text: lastRunText(last), steps: [runNow, history], tone: "warning" };
}
