import { useCallback, useMemo, useState } from "react";
import { Play } from "lucide-react";
import { ExportIcon } from "@/components/ui/transferIcons";
import { Button, ConfirmDialog, Field, Input, NumberInput, StopIcon } from "@/components/ui";
import { useAutofocusSelect } from "@/hooks/useAutofocusSelect";
import {
  networkPingSweep,
  networkPingSweepCancel,
  onSweepResult,
  onSweepProgress,
  onSweepComplete,
  onSweepError,
} from "@/services/networkApi";
import type { NetworkToolRun, PingSweepSummary } from "@/types/network";
import { formatLatencyMs } from "@/utils/formatters";
import { resolveUiLocale } from "@/utils/locale";
import { NetworkToolError } from "./NetworkToolError";
import { TcpFallbackNotice } from "./TcpFallbackNotice";
import { DiagnosticResultsTable, type ResultColumn } from "./DiagnosticResultsTable";
import { hostRowActions } from "@/utils/networkToolActions";
import { exportNetworkResults, pingSweepResultsTable, tableToCsv } from "./exportResults";
import { ResultStateBadge } from "./ResultStateBadge";
import { NetworkToolHistory } from "./NetworkToolHistory";
import { CopyResultsButton } from "./CopyResultsButton";
import { resultsToText, rowCopies } from "./copyResults";
import { paramNumber, paramString, useRecordRunOnFinish, useRerunAfterUpdate } from "./runHistory";
import { validateHost, validateIntRange } from "@/utils/fieldValidation";
import { countHosts } from "@/utils/scanEstimate";
import { useNetworkTask, type NetworkTaskContext } from "@/hooks/useNetworkTask";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { insertSortedByHost } from "@/utils/hostSort";
import { HostOrderField } from "./HostOrderField";
import { ResultsBar } from "./ResultsBar";
import { useHostOrder } from "./useHostOrder";
import { useReportNetworkRunState } from "./networkToolRunState";
import { useReportNetworkRun, useTabRunLocation } from "./networkToolTab";
import { NetworkRunProgress } from "./NetworkRunProgress";
import { runProgressText, stoppedText, useRunProgress } from "./runProgress";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { NetworkPanelHeader } from "./NetworkPanelHeader";
import { useEditedFieldError } from "./useEditedFieldError";
import { useRunLocationReady } from "./useRunLocationReady";
/** Host count above which the sweep warns before starting. */
const LARGE_SWEEP_THRESHOLD = 1024;

interface PingSweepPanelProps {
  prefillHost?: string;
}

interface SweepRow {
  host: string;
  latencyMs?: number | null;
  hostname?: string | null;
}

const sweepRowHost = (r: SweepRow) => r.host;

/**
 * Ping Sweep diagnostic tab content.
 *
 * Enumerates the hosts of a CIDR / IP range and ICMP-pings each concurrently,
 * streaming the responders into a live table. Non-responders are tallied and
 * surfaced in the footer. When ICMP isn't allowed and the probes fell back to
 * a TCP connect on port 80, a note says so (#8814). Mirrors the Port Scanner's range input, large-scan
 * warning, and Stop wiring.
 */
export function PingSweepPanel({ prefillHost }: PingSweepPanelProps) {
  const [host, setHost] = useState(prefillHost ?? "");
  const reportRun = useReportNetworkRun();
  // The tab's own run location (#6878); a plain tab follows "Run on".
  const runLocation = useTabRunLocation();
  const [timeoutMs, setTimeoutMs] = useState<number | "">(1000);
  const [concurrency, setConcurrency] = useState<number | "">(64);
  // Responders in arrival ("response") order, plus the same rows kept in
  // numeric address order as they stream in (#5067).
  const [results, setResults] = useState<SweepRow[]>([]);
  const [resultsByAddress, setResultsByAddress] = useState<SweepRow[]>([]);
  const { order, setOrder } = useHostOrder();
  const [summary, setSummary] = useState<PingSweepSummary | null>(null);
  // Hosts done of all (#9210); an older agent sends no count.
  const { progress, reset: resetProgress, report: reportProgress } = useRunProgress();
  const [warnOpen, setWarnOpen] = useState(false);
  // Local, deferred opt-out state — committed to settings only on confirm,
  // discarded on cancel (honours the ConfirmDialog checkbox contract).
  const [dontWarnAgain, setDontWarnAgain] = useState(false);

  // Persisted "warn before a large sweep" preference. Defaults to true when
  // unset; the dialog's opt-out flips it off, re-enabled from General settings.
  const settings = useProjectedSettings();
  const warnLargeSweep = settings.warnLargePingSweep;
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);

  const hostRef = useAutofocusSelect<HTMLInputElement>();

  const timeoutError = validateIntRange(timeoutMs, { min: 1, max: 600_000, label: "Timeout" });
  const concurrencyError = validateIntRange(concurrency, {
    min: 1,
    max: 2000,
    label: "Concurrency",
  });
  const hostError = validateHost(host);
  // Shown only once the user edits the field, never on a fresh or restored tab (#8113).
  const { shown: hostShown, markEdited: markHostEdited } = useEditedFieldError(hostError);
  const fieldsValid = !hostError && !timeoutError && !concurrencyError;
  // Where it runs must be able to take the run (#8337).
  const runPlace = useRunLocationReady("ping-sweep");
  const canRun = fieldsValid && runPlace.ready;

  // Number of hosts the range expands to; drives the large-sweep warning.
  // Recomputed only when the host input changes.
  const hostEstimate = useMemo(() => countHosts(host), [host]);

  const subscribe = useCallback(
    async ({ forTask, register, finish }: NetworkTaskContext) => {
      register(
        await onSweepProgress((p) => forTask(p.taskId, () => reportProgress(p.done, p.total)))
      );
      register(
        await onSweepResult((p) =>
          forTask(p.taskId, () => {
            const row = { host: p.host, latencyMs: p.latencyMs, hostname: p.hostname };
            setResults((prev) => [...prev, row]);
            setResultsByAddress((prev) => insertSortedByHost(prev, row, sweepRowHost));
          })
        )
      );
      register(
        await onSweepComplete((p) =>
          forTask(p.taskId, () => {
            setSummary(p.summary);
            finish("completed");
          })
        )
      );
      register(
        await onSweepError((p) =>
          forTask(p.taskId, () => {
            finish("error", p.error, p.code);
          })
        )
      );
    },
    [reportProgress]
  );

  const { status, error, errorCode, run, stop } = useNetworkTask({
    logScope: "ping_sweep",
    stopFailedTitle: "Couldn't stop the ping sweep",
    start: useCallback(() => {
      reportRun(host);
      return networkPingSweep(host, Number(timeoutMs), Number(concurrency), undefined, runLocation);
    }, [host, timeoutMs, concurrency, reportRun, runLocation]),
    cancel: networkPingSweepCancel,
    onReset: useCallback(() => {
      setResults([]);
      setResultsByAddress([]);
      setSummary(null);
      resetProgress();
    }, [resetProgress]),
    subscribe,
  });

  const handleRun = useCallback(async () => {
    if (!canRun) return;
    // Skip the warning when the user previously opted out (warnLargePingSweep
    // === false); the sweep then starts directly. Unset defaults to warning.
    if (hostEstimate > LARGE_SWEEP_THRESHOLD && warnLargeSweep !== false) {
      setWarnOpen(true);
      return;
    }
    await run();
  }, [canRun, hostEstimate, warnLargeSweep, run]);

  const handleConfirmLargeSweep = useCallback(async () => {
    // Deferred opt-out: persist only when confirmed with the box ticked.
    if (dontWarnAgain) {
      void updateSettingsWith((s) => ({ ...s, warnLargePingSweep: false }));
    }
    setDontWarnAgain(false);
    setWarnOpen(false);
    await run();
  }, [dontWarnAgain, updateSettingsWith, run]);

  const handleCancelLargeSweep = useCallback(() => {
    setDontWarnAgain(false);
    setWarnOpen(false);
  }, []);

  const columns: ResultColumn[] = [
    { key: "host", label: "Host", fit: "nowrap" },
    { key: "status", label: "Status", fit: "nowrap" },
    { key: "latencyMs", label: "RTT", fit: "nowrap" },
    { key: "hostname", label: "Name", fit: "wrap" },
  ];

  const displayed = order === "address" ? resultsByAddress : results;
  const formattedRows = displayed.map((r) => ({
    host: r.host,
    // Only responders are listed; each draws the shared "answered" state (#8339).
    status: <ResultStateBadge state="up" />,
    latencyMs: formatLatencyMs(r.latencyMs),
    hostname: r.hostname ?? "—",
  }));
  const footer = summary
    ? `Swept ${summary.total} host${summary.total === 1 ? "" : "s"} in ${(
        summary.elapsedMs / 1000
      ).toFixed(1)}s — ${summary.up} up, ${summary.down} down`
    : status === "canceled"
      ? stoppedText("Sweep", progress.done, "host")
      : status === "running"
        ? progress.total == null
          ? `Sweeping… ${results.length} up so far`
          : runProgressText("Swept", progress, { extras: [`${results.length} up`] })
        : null;
  // The responders as text, in the order shown (#7087).
  const displayedTable = pingSweepResultsTable(displayed);
  const copyText = () => resultsToText([`Ping sweep ${host}`, footer], displayedTable);
  // Export writes what Copy holds, in the order shown, like every other tool (#8339).
  const handleExport = useCallback(async () => {
    await exportNetworkResults(
      `ping-sweep-${host || "results"}`,
      tableToCsv(pingSweepResultsTable(displayed))
    );
  }, [host, displayed]);

  // Record every finished sweep to the local history.
  // The tab shows whether the run is going, done or failed (#7088).
  useReportNetworkRunState(status);
  useRecordRunOnFinish("ping-sweep", status, () => ({
    params: {
      host,
      timeoutMs: timeoutMs === "" ? null : timeoutMs,
      concurrency: concurrency === "" ? null : concurrency,
    },
    summary: summary
      ? `${summary.up} up, ${summary.down} down of ${summary.total} host${summary.total === 1 ? "" : "s"}`
      : `${results.length} up`,
    table: pingSweepResultsTable(resultsByAddress),
    error,
  }));

  const requestRerun = useRerunAfterUpdate(handleRun);
  const handleRerun = useCallback(
    (past: NetworkToolRun) => {
      setHost(paramString(past, "host"));
      setTimeoutMs(paramNumber(past, "timeoutMs"));
      setConcurrency(paramNumber(past, "concurrency"));
      requestRerun();
    },
    [requestRerun]
  );

  return (
    <form className="network-panel" data-testid="ping-sweep-panel">
      <NetworkPanelHeader title="Ping sweep" />

      <div className="network-panel__form">
        <Field
          className="network-panel__field"
          label="Subnet or range"
          htmlFor="ping-sweep-host"
          error={hostShown ?? undefined}
        >
          <Input
            ref={hostRef}
            id="ping-sweep-host"
            value={host}
            onChange={(e) => {
              setHost(e.target.value);
              markHostEdited();
            }}
            placeholder="192.168.1.0/24, 10.0.0.1-10.0.0.5"
            error={!!hostShown}
            data-testid="ping-sweep-host"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Timeout (ms)"
          htmlFor="ping-sweep-timeout"
          error={timeoutError ?? undefined}
        >
          <NumberInput
            id="ping-sweep-timeout"
            value={timeoutMs}
            onValueChange={setTimeoutMs}
            error={!!timeoutError}
            data-testid="ping-sweep-timeout"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Concurrency"
          htmlFor="ping-sweep-concurrency"
          error={concurrencyError ?? undefined}
        >
          <NumberInput
            id="ping-sweep-concurrency"
            value={concurrency}
            onValueChange={setConcurrency}
            error={!!concurrencyError}
            data-testid="ping-sweep-concurrency"
          />
        </Field>
        <div className="network-panel__actions network-panel__actions--run">
          <Button
            variant="secondary"
            size="sm"
            icon={<ExportIcon size={ICON_SIZE.sm} />}
            disabled={displayed.length === 0}
            onClick={handleExport}
            data-testid="ping-sweep-export"
          >
            Export
          </Button>
          <CopyResultsButton
            getText={copyText}
            disabled={displayed.length === 0}
            data-testid="ping-sweep-copy"
          />
          {status === "running" ? (
            <Button
              variant="danger"
              size="sm"
              icon={<StopIcon size={ICON_SIZE.sm} />}
              pendingLabel="Stopping…"
              errorToast={false}
              successFlash={false}
              onClick={stop}
              data-testid="ping-sweep-stop"
            >
              Stop
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              icon={<Play size={ICON_SIZE.sm} />}
              pendingLabel="Starting…"
              errorToast={false}
              successFlash={false}
              type="submit"
              disabled={!fieldsValid}
              {...runPlace.startProps}
              onClick={handleRun}
              data-testid="ping-sweep-run"
            >
              Start
            </Button>
          )}
        </div>
      </div>

      {summary?.tcpFallback && <TcpFallbackNotice data-testid="ping-sweep-tcp-fallback" />}
      {error && <NetworkToolError error={error} code={errorCode} tool="ping-sweep" />}
      {status === "running" && (
        <NetworkRunProgress
          progress={progress}
          label="Ping sweep progress"
          data-testid="ping-sweep-progress"
        />
      )}

      {results.length > 0 && (
        <ResultsBar data-testid="ping-sweep-results-bar">
          <HostOrderField
            id="ping-sweep-order"
            order={order}
            onChange={setOrder}
            data-testid="ping-sweep-order"
          />
        </ResultsBar>
      )}

      <DiagnosticResultsTable
        columns={columns}
        rows={formattedRows}
        rowTestIdPrefix="ping-sweep-result"
        footerTestId="ping-sweep-footer"
        rowActions={(i) => hostRowActions(displayed[i]?.host ?? "")}
        rowCopies={(i) =>
          rowCopies(displayedTable.rows[i], { id: "address", text: displayed[i]?.host })
        }
        rowLabel={(i) => displayed[i]?.host ?? ""}
        footer={footer}
      />

      <NetworkToolHistory
        tool="ping-sweep"
        onRerun={handleRerun}
        rerunDisabled={status === "running"}
      />

      <ConfirmDialog
        open={warnOpen}
        title="Large ping sweep"
        variant="warn"
        description="Confirm before starting a sweep that may take a while."
        message={`This sweep will ping about ${hostEstimate.toLocaleString(resolveUiLocale())} hosts and may take a while. Continue?`}
        confirmLabel="Start sweep"
        confirmVariant="primary"
        testIdBase="ping-sweep-warn"
        data-testid="ping-sweep-warn-modal"
        dontAskAgain={{
          checked: dontWarnAgain,
          onChange: setDontWarnAgain,
          label: "Don't warn again",
        }}
        onConfirm={handleConfirmLargeSweep}
        onCancel={handleCancelLargeSweep}
      />
    </form>
  );
}
