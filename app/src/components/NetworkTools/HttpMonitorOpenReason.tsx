import { BreakableToken } from "@/components/ui";
import type { HttpMonitorState } from "@/types/network";
import { monitorServiceState } from "@/utils/serviceState";
import "@/components/ServiceListItem/ServiceListItem.css";
import { monitorFailure, type MonitorNextStep } from "./monitorRow";

interface HttpMonitorOpenReasonProps {
  monitor: HttpMonitorState;
  nextSteps: MonitorNextStep[];
  onNextStep: (step: MonitorNextStep["id"]) => void;
}

/**
 * Why the open monitor does not check, or why its last check failed, with
 * what helps, in the words of its sidebar row (#7955).
 */
export function HttpMonitorOpenReason({
  monitor,
  nextSteps,
  onNextStep,
}: HttpMonitorOpenReasonProps) {
  const reason = monitor.reason ?? monitorFailure(monitor);
  if (!reason && nextSteps.length === 0) return null;
  return (
    <span
      className="service-row__reason network-panel__open-reason"
      // Coloured as on its sidebar row: a failed check or one not started is
      // an error, an offline agent is not.
      data-state={monitor.reason ? monitorServiceState(monitor) : "error"}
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
