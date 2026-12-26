import type { RowReason } from "@/components/Sidebar/RowReasonLine";
import { offersRetry } from "@/components/Sidebar/rowReasonRetry";
import {
  serviceFails,
  serviceLeadStep,
  type ServiceModel,
  type ServiceNextStep,
} from "@/utils/serviceModel";
import type { ServiceReasonStepId } from "./serviceRowTestIds";

/**
 * What a service row says under it, at rest (#8787), on the sidebar's one
 * failed-row line (`RowReasonLine`, #6160, #8333): why it failed or does not
 * run, and the steps its menu lists first — the fix, then the other next
 * steps, then Retry only when no step fixes it. A failed row, one whose
 * connection was deleted, and a running one that fails (#9037; counted as
 * failing since #8499) say it; the states on their way keep their word marks,
 * so the list does not jump. A running one that fails says it in the warning
 * tone, led by the step that makes it work (`serviceLeadStep`), and never
 * offers Retry: it runs.
 *
 * @param steps the row's next steps in its menu's order, the fix first.
 */
export function serviceRowReason(
  model: ServiceModel,
  steps: readonly ServiceNextStep[]
): RowReason<ServiceReasonStepId> | undefined {
  const text = model.reason ?? model.stateLabel;
  if (!text) return undefined;
  if (model.state === "running" && serviceFails(model)) return failingReason(model, text, steps);
  if (model.state !== "error" && model.state !== "needsConnection") return undefined;
  // Retry fails again until a fix is done (#8415): it is offered only without one.
  const retry = offersRetry(steps)
    ? model.actions.find((action) => action.id === "retry")
    : undefined;
  return {
    text,
    steps: [
      ...steps.map((step) => ({ id: step.id, label: step.label })),
      ...(retry ? [{ id: "retry" as const, label: retry.label }] : []),
    ],
    tone: "error",
  };
}

/** A running row that fails (#9037): its reason, its lead step first, no Retry. */
function failingReason(
  model: ServiceModel,
  text: string,
  steps: readonly ServiceNextStep[]
): RowReason<ServiceReasonStepId> {
  const lead = serviceLeadStep(model);
  const first = steps.find((step) => step.id === lead?.id);
  const ordered = first ? [first, ...steps.filter((step) => step !== first)] : steps;
  return {
    text,
    steps: ordered.map((step) => ({ id: step.id, label: step.label })),
    tone: "warning",
  };
}
