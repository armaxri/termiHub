import { useEffect, useState } from "react";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { clock } from "@/utils/clock";
import { setupElapsedView, type SetupElapsedView } from "@/components/Sidebar/agentSetupElapsed";

/** How often the setup clock is redrawn. */
const TICK_MS = 1000;

/**
 * The clock of the agent's running setup (#6692), redrawn every second while
 * the setup installs; `null` when no setup runs.
 */
export function useAgentSetupElapsed(agentId: string): SetupElapsedView | null {
  const installing = useAgentSetupStatus((s) => s.phases[agentId] === "installing");
  const since = useAgentSetupStatus((s) => s.installingSince[agentId]);
  const lastActivity = useAgentSetupStatus((s) => s.lastActivityAt[agentId]);
  const [now, setNow] = useState(() => clock.now());

  const running = installing && since !== undefined;
  useEffect(() => {
    if (!running) return;
    const timer = clock.setInterval(() => setNow(clock.now()), TICK_MS);
    return () => clock.clearInterval(timer);
  }, [running]);

  if (!running) return null;
  return setupElapsedView(Math.max(now, since), since, lastActivity);
}
