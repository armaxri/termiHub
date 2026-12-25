import { Braces } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { ExportIcon } from "@/components/ui/transferIcons";
import { Button, Modal } from "@/components/ui";
import type { NetworkToolRun } from "@/types/network";
import { DiagnosticResultsTable } from "./DiagnosticResultsTable";
import { NetworkToolError } from "./NetworkToolError";
import { RunStatusBadge } from "./ResultStateBadge";
import { exportNetworkResults } from "./exportResults";
import { CopyResultsButton } from "./CopyResultsButton";
import { resultsToText } from "./copyResults";
import { runToCsv, runsToJson } from "./runHistory";
import {
  formatRunTime,
  runErrorPlace,
  runLocationLabel,
  runParamLabel,
  runTargetHost,
  TOOL_LABEL,
} from "./runHistoryFormat";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface NetworkRunDetailDialogProps {
  /** The run to show; the dialog is closed when `null`. */
  run: NetworkToolRun | null;
  /** Agent id → display name, for the "Ran on" line. */
  agentNames: Record<string, string>;
  onClose: () => void;
  /** Re-run with the recorded params; omitted when the panel cannot re-run. */
  onRerun?: (run: NetworkToolRun) => void;
}

/**
 * Read-only view of one recorded network-tool run: when and where it
 * ran, with which parameters, how it ended, and its stored result table —
 * exportable as CSV or JSON, and re-runnable with the same parameters.
 */
export function NetworkRunDetailDialog({
  run,
  agentNames,
  onClose,
  onRerun,
}: NetworkRunDetailDialogProps) {
  if (!run) return null;

  const baseName = `${run.tool}-${run.startedAt.slice(0, 19)}`;
  const result = run.result;
  const columns = (result?.columns ?? []).map((label, i) => ({ key: String(i), label }));
  const rows = (result?.rows ?? []).map((row) =>
    Object.fromEntries(row.map((cell, i) => [String(i), cell == null ? null : String(cell)]))
  );
  const trimmed = result != null && result.totalRows > result.rows.length;
  // The recorded run as text (#7087): what ran, its summary, then its table.
  const params = Object.entries(run.params)
    .filter(([, value]) => value != null && value !== "")
    .map(([key, value]) => `${runParamLabel(run.tool, key)}: ${String(value)}`)
    .join(" · ");
  const copyText = () =>
    resultsToText(
      [`${TOOL_LABEL[run.tool]} run · ${formatRunTime(run.startedAt)}`, params, run.summary],
      result ?? undefined
    );

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${TOOL_LABEL[run.tool]} run`}
      description="A recorded network tool run (read-only)"
      size="lg"
      data-testid="network-run-detail"
      footer={
        <>
          <Button
            variant="secondary"
            size="sm"
            icon={<ExportIcon size={ICON_SIZE.sm} />}
            disabled={!result}
            onClick={() => exportNetworkResults(baseName, runToCsv(run))}
            data-testid="network-run-detail-export-csv"
          >
            Export CSV
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<Braces size={ICON_SIZE.sm} />}
            onClick={() => exportNetworkResults(baseName, runsToJson([run]), "json")}
            data-testid="network-run-detail-export-json"
          >
            Export JSON
          </Button>
          <CopyResultsButton
            getText={copyText}
            disabled={!result && !run.summary}
            data-testid="network-run-detail-copy"
          />
          {onRerun && (
            <Button
              variant="primary"
              size="sm"
              icon={<MEANING_ICONS.runAgain size={ICON_SIZE.sm} />}
              onClick={() => {
                onRerun(run);
                onClose();
              }}
              data-testid="network-run-detail-rerun"
            >
              Re-run
            </Button>
          )}
        </>
      }
    >
      <dl className="network-run-detail__meta">
        <dt>Started</dt>
        <dd>{formatRunTime(run.startedAt)}</dd>
        <dt>Ended</dt>
        <dd>{formatRunTime(run.endedAt)}</dd>
        <dt>Ran on</dt>
        <dd>{runLocationLabel(run.runLocation, agentNames)}</dd>
        <dt>Status</dt>
        <dd data-testid="network-run-detail-status">
          <RunStatusBadge status={run.status} />
        </dd>
        {Object.entries(run.params).map(([key, value]) => (
          <div key={key} className="network-run-detail__param" data-param={key}>
            <dt>{runParamLabel(run.tool, key)}</dt>
            <dd>{value == null || value === "" ? "—" : String(value)}</dd>
          </div>
        ))}
      </dl>
      {run.summary && (
        <div className="network-panel__stats" data-testid="network-run-detail-summary">
          {run.summary}
        </div>
      )}
      {run.error && (
        // The failure as the tool panel showed it (#8435): the same heading,
        // sentence and next step, with the raw text behind Details.
        <NetworkToolError
          error={run.error}
          tool={run.tool}
          host={runTargetHost(run)}
          place={runErrorPlace(run.runLocation, agentNames)}
          pastRun
          onStep={onClose}
          testId="network-run-detail-error"
        />
      )}
      <DiagnosticResultsTable
        columns={columns}
        rows={rows}
        rowTestIdPrefix="network-run-detail-row"
        footer={
          trimmed
            ? `Showing the first ${result.rows.length} of ${result.totalRows} rows (history keeps a bounded copy)`
            : null
        }
      />
    </Modal>
  );
}
