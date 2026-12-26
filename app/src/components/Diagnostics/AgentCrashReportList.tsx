import { useCallback, useEffect, useState } from "react";
import { Button, InlineStatus } from "@/components/ui";
import { listAgentCrashReports } from "@/services/api";
import type { AgentCrashReports } from "@/types/diagnostics";
import { errorMessage } from "@/utils/errorMessage";
import { CrashReportRow } from "./CrashReportRow";
import "./CrashReportRow.css";

/** Props of {@link AgentCrashReportList}. */
export interface AgentCrashReportListProps {
  /** The agent whose reports are listed. */
  agentId: string;
  /** The agent's display name. */
  agentName: string;
  /** Opens one of its reports in the viewer. */
  onView: (name: string) => void;
}

type ListState =
  | { state: "loading" }
  | { state: "ready"; agent: AgentCrashReports | null }
  | { state: "error"; message: string };

/**
 * One agent's crash reports, newest first (#9170): the viewer's body for the
 * agent menu's and the palette's "Crash reports…". Each is named by when it
 * happened, with View report, in the rows Settings lists local reports with.
 * An agent that is not connected, too old to share them, or whose listing
 * failed says so; a failed listing offers Retry.
 */
export function AgentCrashReportList({ agentId, agentName, onView }: AgentCrashReportListProps) {
  const [list, setList] = useState<ListState>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setList({ state: "loading" });
    let cancelled = false;
    listAgentCrashReports()
      .then((agents) => {
        if (!cancelled)
          setList({ state: "ready", agent: agents.find((a) => a.agentId === agentId) ?? null });
      })
      .catch((err: unknown) => {
        if (!cancelled) setList({ state: "error", message: errorMessage(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  if (list.state === "loading") {
    return (
      <p className="diagnostics__note" data-testid="agent-crash-reports-loading">
        Looking for crash reports on {agentName}…
      </p>
    );
  }
  if (list.state === "error" || list.agent?.error) {
    const reason = list.state === "error" ? list.message : list.agent?.error;
    return (
      <div className="diagnostics__status" data-testid="agent-crash-reports-error">
        <InlineStatus
          kind="error"
          role="alert"
          message={`Couldn't list the crash reports on ${agentName}: ${reason}`}
        />
        <Button
          variant="secondary"
          size="sm"
          onClick={retry}
          data-testid="agent-crash-reports-retry"
        >
          Retry
        </Button>
      </div>
    );
  }
  const agent = list.agent;
  const summary =
    agent === null
      ? `${agentName} is not connected, so its crash reports can't be fetched. Connect it, then try again.`
      : !agent.supported
        ? `This version of ${agentName} cannot share crash reports. Update the agent to see them.`
        : agent.reports.length === 0
          ? `No crash reports. ${agentName} has not crashed on its host.`
          : `${agent.reports.length} crash ${agent.reports.length === 1 ? "report" : "reports"} on ${agentName}'s host. Nothing was sent anywhere.`;
  return (
    <div className="crash-reports" data-testid="agent-crash-reports">
      <span className="crash-reports__summary" data-testid="agent-crash-reports-summary">
        {summary}
      </span>
      {agent && agent.supported && agent.reports.length > 0 && (
        <ul className="crash-reports__list">
          {agent.reports.map((r) => (
            <CrashReportRow
              key={r.name}
              name={r.name}
              onView={() => onView(r.name)}
              testIdPrefix="agent-crash-report"
            />
          ))}
        </ul>
      )}
    </div>
  );
}
