import { useCallback } from "react";

import { toast } from "@/components/ui";
import { RunLocationSelect } from "@/components/RunLocationSelect";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useRunLocationStore } from "@/store/runLocationStore";
import { useAppStore } from "@/store/appStore";
import { encodeRunLocation, THIS_COMPUTER, type RunLocation } from "@/utils/runLocation";
import type { MonitoringEntry } from "@/types/monitoring";

/** Props for {@link MonitorRunLocation}. */
interface MonitorRunLocationProps {
  /** The system monitor whose execution host is being chosen. */
  entry: MonitoringEntry;
}

/**
 * The "Run on" control for a **system monitor** (#2593): choose whether the
 * monitor runs on this computer or a connected agent's own host. Mirrors
 * {@link import("../NetworkTools/NetworkToolRunLocation").NetworkToolRunLocation}
 * so the system-monitor vantage is a first-class choice, consistent with the
 * network-tool and HTTP-monitor selectors.
 *
 * System monitoring is `LocalOrAgent`: the agent path routes
 * `monitoring.subscribe`/`unsubscribe` through the chosen agent so the streamed
 * samples come from the agent host. Because a system monitor is a live,
 * session-keyed subscription, changing its vantage **reconnects** it — the
 * current subscription is torn down and re-opened on the newly chosen host. The
 * choice is recorded in {@link useRunLocationStore} so the selector keeps
 * showing the chosen vantage and a later reconnect keeps it; the update is
 * optimistic and rolls back on failure, opening the monitor again where it
 * ran; when that fails too the toast says monitoring stopped (#9340).
 */
export function MonitorRunLocation({ entry }: MonitorRunLocationProps) {
  const { remoteAgents: agents } = useProjectedAgents();
  const value = useRunLocationStore((s) => s.systemMonitorLocations[entry.key]) ?? THIS_COMPUTER;
  const setLocation = useRunLocationStore((s) => s.setSystemMonitorLocation);
  const connectMonitoring = useAppStore((s) => s.connectMonitoring);
  const disconnectMonitoring = useAppStore((s) => s.disconnectMonitoring);

  const handleChange = useCallback(
    async (location: RunLocation): Promise<void> => {
      // No-op when the vantage is unchanged so an idle re-select never churns a
      // live subscription.
      if (encodeRunLocation(location) === encodeRunLocation(value)) return;

      const previous = value;
      setLocation(entry.key, location); // optimistic
      try {
        // Reconnect so the streamed samples come from the chosen host: tear the
        // current subscription down, then re-open on the new vantage.
        await disconnectMonitoring(entry.key);
        await connectMonitoring(entry.key, entry.host, location);
      } catch (err: unknown) {
        // The old subscription is already gone (#9340): open it again where it
        // ran, so the selector's rolled-back value is true, or say plainly
        // that monitoring stopped.
        setLocation(entry.key, previous);
        const retry = () => void handleChange(location);
        try {
          await connectMonitoring(entry.key, entry.host, previous);
          toast.failure({
            title: "Couldn't change run location",
            reason: err,
            next: "Monitoring still runs where it did.",
            retry,
          });
        } catch {
          toast.failure({
            title: "Couldn't change run location",
            reason: err,
            next: "Monitoring stopped.",
            retry,
          });
        }
      }
    },
    [entry.key, entry.host, value, setLocation, connectMonitoring, disconnectMonitoring]
  );

  return (
    <RunLocationSelect
      value={value}
      agents={agents}
      onChange={handleChange}
      aria-label={`Run monitor for ${entry.host ?? entry.key} on`}
      data-testid={`monitor-runloc-${entry.key}`}
    />
  );
}
