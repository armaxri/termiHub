import type { HttpMonitorState } from "@/types/network";
import type { RemoteAgentDefinition } from "@/types/connection";
import { hostChoice } from "@/utils/hostChoice";
import { HttpMonitorRow } from "./HttpMonitorRow";
import { monitorNextSteps, monitorRunActions, type MonitorNextStep } from "./monitorRow";

interface HttpMonitorListProps {
  monitors: HttpMonitorState[];
  agents: RemoteAgentDefinition[];
  onNextStep: (step: MonitorNextStep["id"], id: string) => void;
  onShow: (id: string) => void;
  onEdit: (id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onStop: (id: string) => void;
  onRemove: (id: string) => void;
}

/**
 * The HTTP monitor panel's saved monitors (running, paused and stopped), each
 * with what can be done with it now: show its checks, edit it, run or stop it,
 * delete it.
 */
export function HttpMonitorList({ monitors, agents, ...handlers }: HttpMonitorListProps) {
  if (monitors.length === 0) return null;
  return (
    <>
      <div className="ui-section-label network-panel__section-title">Monitors</div>
      {monitors.map((m) => {
        // Where it runs is stored with it (#6039).
        const location = hostChoice(m.config.host);
        const agent =
          location.kind === "agent" ? agents.find((a) => a.id === location.agentId) : undefined;
        return (
          <HttpMonitorRow
            key={m.config.id}
            monitor={m}
            runs={monitorRunActions(m, location)}
            nextSteps={monitorNextSteps(m, location, agent?.connectionState === "connected")}
            whereUnknown={location.kind === "unreadable"}
            runsOn={
              // An unreadable one says so in its reason line.
              location.kind === "agent" ? (agent?.name ?? location.agentId) : undefined
            }
            {...handlers}
          />
        );
      })}
    </>
  );
}
