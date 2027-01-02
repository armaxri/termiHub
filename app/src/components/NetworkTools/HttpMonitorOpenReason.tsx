import { BreakableToken } from "@/components/ui";
import type { HttpMonitorState } from "@/types/network";
import { monitorServiceState } from "@/utils/serviceState";
import "@/components/ServiceListItem/ServiceListItem.css";
import { monitorReason, monitorStartHeldBack, type MonitorNextStep } from "./monitorRow";

interface HttpMonitorOpenReasonProps {
  /** Its id: a held-back Start is described by it (#10222). */
  id?: string;
  monitor: HttpMonitorState;
  /** Its agent's name while that is not connected (#10222). */
  offlineAgent?: string;
  nextSteps: MonitorNextStep[];
  onNextStep: (step: MonitorNextStep["id"]) => void;
}

/**
 * Why the open monitor does not check, or why its last check failed, with
 * what helps, in the words of its sidebar row (#7955).
 */
export function HttpMonitorOpenReason({
  id,
  monitor,
  offlineAgent,
  nextSteps,
  onNextStep,
}: HttpMonitorOpenReasonProps) {
  const reason = monitorReason(monitor, offlineAgent);
  if (!reason && nextSteps.length === 0) return null;
  // Coloured as on its sidebar row: a failed check or one not started is an
  // error; an offline agent is not, also when it did not start (#10222).
  const state = monitorStartHeldBack(monitor, offlineAgent)
    ? "notReachable"
    : monitor.reason
      ? monitorServiceState(monitor)
      : "error";
  return (
    <span
      id={id}
      className="service-row__reason network-panel__open-reason"
      data-state={state}
      data-testid="http-monitor-reason"
    >
      {reason && <BreakableToken text={reason} />}
      {nextSteps.map((step) => (
        <span key={step.id}>
          {" "}
          <button
            type="button"
            className="service-row__next"
            onClick={() => onNextStep(step.id)}
            data-testid={`http-monitor-step-${step.id}`}
          >
            {step.label}
          </button>
        </span>
      ))}
    </span>
  );
}
