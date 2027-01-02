import { TreeRowMark } from "@/components/Sidebar/TreeListRow";
import type { HttpMonitorState } from "@/types/network";
import type { HostChoice } from "@/utils/hostChoice";
import { monitorMark } from "./monitorMark";
import { monitorMarkText, monitorRowMarker } from "./monitorRow";

interface HttpMonitorOpenStateProps {
  monitor: HttpMonitorState;
  /** The ticking "now" its ages and overdue flag are read against. */
  now: number;
  /** Where it runs, as stored. */
  host: HostChoice;
  /** Whether the agent it runs on is connected. */
  agentConnected: boolean;
  /** Its agent's name while that is not connected (#10222). */
  offlineAgent?: string;
}

/**
 * The open monitor's state on its page header (#9093): the mark its sidebar
 * row shows (`monitorMark`, from the same state helper, so page and row never
 * disagree), with the row's state word beside a mark that shows no word of its
 * own: "● Up", "Down", "Overdue", and "Stopped" for one the user stopped,
 * whose row has no mark.
 */
export function HttpMonitorOpenState({
  monitor,
  now,
  host,
  agentConnected,
  offlineAgent,
}: HttpMonitorOpenStateProps) {
  const marker = monitorRowMarker(monitor, now, offlineAgent);
  // A stop owed to an agent that is gone waits for it: "Pending" (#8414).
  const stopOwed = host.kind === "agent" && !agentConnected;
  const look = monitorMark(marker.kind, monitorMarkText(monitor, now, offlineAgent), stopOwed);
  return (
    <span
      className="network-panel__open-state"
      data-testid="http-monitor-state"
      data-kind={marker.kind}
    >
      {look && <TreeRowMark {...look} testId="http-monitor-state-mark" />}
      {!look?.word && (
        <span className="network-panel__open-state-word" data-testid="http-monitor-state-word">
          {marker.label}
        </span>
      )}
    </span>
  );
}
