import type { RowReason } from "@/components/Sidebar/RowReasonLine";
import type { ServiceModel, ServiceNextStep } from "@/utils/serviceModel";
import type { ServiceReasonStepId } from "./serviceRowTestIds";

/**
 * What a service row says under it, at rest (#8787), on the sidebar's one
 * failed-row line (`RowReasonLine`, #6160, #8333): why it failed or does not
 * run, and the steps its menu lists first — the fix, then the other next
 * steps, then Retry only when no step fixes it. Only a failed row and one
 * whose connection was deleted say it; a running one that fails and the states
 * on their way keep their word marks, so the list does not jump.
 *
 * @param steps the row's next steps in its menu's order, the fix first.
 */
export function serviceRowReason(
  model: ServiceModel,
  steps: readonly ServiceNextStep[]
): RowReason<ServiceReasonStepId> | undefined {
  if (model.state !== "error" && model.state !== "needsConnection") return undefined;
  const text = model.reason ?? model.stateLabel;
  if (!text) return undefined;
  // Retry fails again until a fix is done (#8415): it is offered only without one.
  const retry = steps.some((step) => step.fix)
    ? undefined
    : model.actions.find((action) => action.id === "retry");
  return {
    text,
    steps: [
      ...steps.map((step) => ({ id: step.id, label: step.label })),
      ...(retry ? [{ id: "retry" as const, label: retry.label }] : []),
    ],
    tone: "error",
  };
}
