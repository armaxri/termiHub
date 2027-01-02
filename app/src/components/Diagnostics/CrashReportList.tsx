import { useCallback, useEffect, useState } from "react";
import { Button, InlineStatus } from "@/components/ui";
import { listAgentCrashReports, listCrashReports, readCrashReport } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { CrashReportRow } from "./CrashReportRow";
import "./CrashReportRow.css";

/** Whose crash reports a {@link CrashReportList} lists. */
export type CrashReportSource =
  | { kind: "local" }
  | {
      kind: "agent";
      /** The agent whose reports are listed. */
      agentId: string;
      /** The agent's display name. */
      agentName: string;
    };

/** Props of {@link CrashReportList}. */
export interface CrashReportListProps {
  /** This computer's reports (#10198) or one agent's (#9170). */
  source: CrashReportSource;
  /** Opens one of its reports in the viewer. */
  onView: (name: string) => void;
}

/** What a listing found: the reports, or why there are none to list. */
type Listing =
  | { kind: "reports"; names: string[] }
  | { kind: "notConnected" }
  | { kind: "unsupported" }
  | { kind: "failed"; reason: string };

type ListState = { state: "loading" } | { state: "ready"; listing: Listing };

/** List this computer's reports (`null`) or an agent's, newest first, as a {@link Listing}. */
async function listReports(agentId: string | null): Promise<Listing> {
  if (agentId === null) {
    const reports = await listCrashReports();
    return { kind: "reports", names: reports.map((r) => r.name) };
  }
  const agent = (await listAgentCrashReports()).find((a) => a.agentId === agentId);
  if (!agent) return { kind: "notConnected" };
  if (agent.error) return { kind: "failed", reason: agent.error };
  if (!agent.supported) return { kind: "unsupported" };
  return { kind: "reports", names: agent.reports.map((r) => r.name) };
}

/** The list's sentences: where the reports are, and what it says when there are none. */
function wording(source: CrashReportSource) {
  if (source.kind === "local") {
    return {
      where: "this computer",
      loading: "Looking for crash reports on this computer…",
      none: "No crash reports. termiHub has not crashed on this computer.",
      count: (n: string) => `${n} on this computer. Nothing was sent anywhere.`,
    };
  }
  const name = source.agentName;
  return {
    where: name,
    loading: `Looking for crash reports on ${name}…`,
    none: `No crash reports. ${name} has not crashed on its host.`,
    count: (n: string) => `${n} on ${name}'s host. Nothing was sent anywhere.`,
  };
}

/**
 * The crash reports of this computer (#10198) or of one agent (#9170), newest
 * first: the viewer's body for "Crash reports…" in the gear menu's Help group,
 * an agent's menu and the palette. Each is named by when it happened, with View
 * report, in the rows Settings lists local reports with; a local row also names
 * the version from the report's header, as Settings' does. An agent that is not
 * connected or too old to share them says so; a failed listing offers Retry.
 */
export function CrashReportList({ source, onView }: CrashReportListProps) {
  const [list, setList] = useState<ListState>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const agentId = source.kind === "agent" ? source.agentId : null;

  useEffect(() => {
    setList({ state: "loading" });
    let cancelled = false;
    listReports(agentId)
      .then((listing) => {
        if (!cancelled) setList({ state: "ready", listing });
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setList({ state: "ready", listing: { kind: "failed", reason: errorMessage(err) } });
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const prefix = source.kind;
  const words = wording(source);

  if (list.state === "loading") {
    return (
      <p className="diagnostics__note" data-testid={`${prefix}-crash-reports-loading`}>
        {words.loading}
      </p>
    );
  }
  const listing = list.listing;
  if (listing.kind === "failed") {
    return (
      <div className="diagnostics__status" data-testid={`${prefix}-crash-reports-error`}>
        <InlineStatus
          kind="error"
          role="alert"
          message={`Couldn't list the crash reports on ${words.where}: ${listing.reason}`}
        />
        <Button
          variant="secondary"
          size="sm"
          onClick={retry}
          data-testid={`${prefix}-crash-reports-retry`}
        >
          Retry
        </Button>
      </div>
    );
  }
  const summary =
    listing.kind === "notConnected"
      ? `${words.where} is not connected, so its crash reports can't be fetched. Connect it, then try again.`
      : listing.kind === "unsupported"
        ? `This version of ${words.where} cannot share crash reports. Update the agent to see them.`
        : listing.names.length === 0
          ? words.none
          : words.count(
              `${listing.names.length} crash ${listing.names.length === 1 ? "report" : "reports"}`
            );
  return (
    <div className="crash-reports" data-testid={`${prefix}-crash-reports`}>
      <span className="crash-reports__summary" data-testid={`${prefix}-crash-reports-summary`}>
        {summary}
      </span>
      {listing.kind === "reports" && listing.names.length > 0 && (
        <ul className="crash-reports__list">
          {listing.names.map((name) => (
            <CrashReportRow
              key={name}
              name={name}
              // A local report is read for its version, as in Settings; a
              // remote one is not read just to be listed.
              read={source.kind === "local" ? readCrashReport : undefined}
              onView={() => onView(name)}
              testIdPrefix={`${prefix}-crash-report`}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
