import { useState, useCallback, useMemo } from "react";
import { CircleCheck, CircleMinus, Play, ShieldAlert } from "lucide-react";
import { ExportIcon } from "@/components/ui/transferIcons";
import {
  Button,
  ConfirmDialog,
  Field,
  Input,
  NumberInput,
  Select,
  Tooltip,
  StopIcon,
} from "@/components/ui";
import { NetworkToolError } from "./NetworkToolError";
import { exportNetworkResults, portScanResultsTable, portScanResultsToCsv } from "./exportResults";
import { NetworkToolHistory } from "./NetworkToolHistory";
import { CopyResultsButton } from "./CopyResultsButton";
import { resultsToText, rowCopies } from "./copyResults";
import { paramNumber, paramString, useRecordRunOnFinish, useRerunAfterUpdate } from "./runHistory";
import { useAutofocusSelect } from "@/hooks/useAutofocusSelect";
import {
  networkPortScan,
  networkPortScanCancel,
  onScanResult,
  onScanComplete,
  onScanError,
} from "@/services/networkApi";
import type { NetworkToolRun, PortScanSummary } from "@/types/network";
import { formatLatencyMs } from "@/utils/formatters";
import { resolveUiLocale } from "@/utils/locale";
import { DiagnosticResultsTable } from "./DiagnosticResultsTable";
import { portScanRowActions } from "@/utils/networkToolActions";
import { validateHost, validateIntRange } from "@/utils/fieldValidation";
import { estimateScanProbes } from "@/utils/scanEstimate";
import { useNetworkTask, type NetworkTaskContext } from "@/hooks/useNetworkTask";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { insertSortedByHost } from "@/utils/hostSort";
import { HostOrderField } from "./HostOrderField";
import { useHostOrder } from "./useHostOrder";
import { serviceForPort } from "./wellKnownPorts";
import { useReportNetworkRunState } from "./networkToolRunState";
import { useReportNetworkRun, useTabRunLocation } from "./networkToolTab";
import { useRunLocationReady } from "./useRunLocationReady";
import {
  defaultPortScanShow,
  filterPortScanRows,
  groupPortScanRows,
  type PortScanShow,
} from "./portScanView";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { NetworkPanelHeader } from "./NetworkPanelHeader";
import { useEditedFieldError } from "./useEditedFieldError";
import { NETWORK_TOOL_TAB_LABEL } from "@/utils/networkToolTabTitle";
/** Probe count above which the scanner warns before starting. */
const LARGE_SCAN_THRESHOLD = 1000;

interface PortScannerPanelProps {
  prefillHost?: string;
  /** The ports to start with, e.g. a saved connection's port (#6833). */
  prefillPorts?: string;
}

interface ScanRow {
  host: string;
  port: number;
  state: string;
  latencyMs?: number | null;
}

const scanRowHost = (r: ScanRow) => r.host;
/** Within one host, address order lists ports ascending. */
const byPort = (a: ScanRow, b: ScanRow) => a.port - b.port;

const SHOW_OPTIONS = [
  { value: "open", label: "Open only" },
  { value: "all", label: "All" },
];

/** What "filtered" means, on its tooltip and in the note above the results. */
const FILTERED_HELP = "No answer: a firewall probably drops it";

/**
 * Each port state's tone and icon (#6834). The icon shapes differ, and the
 * state word stays, so the states read apart without colour.
 */
const STATE_LOOK: Record<string, { tone: string; Icon: typeof CircleCheck }> = {
  open: { tone: "success", Icon: CircleCheck },
  closed: { tone: "neutral", Icon: CircleMinus },
  filtered: { tone: "warning", Icon: ShieldAlert },
};

/** A port state with its tone and icon; "filtered" explains itself on hover. */
function PortStateBadge({ state }: { state: string }) {
  const look = STATE_LOOK[state] ?? STATE_LOOK.closed;
  const badge = (
    <span className={`port-scan__state port-scan__state--${look.tone}`} data-state={state}>
      <look.Icon size={ICON_SIZE.sm} aria-hidden="true" className="port-scan__state-icon" />
      {state}
    </span>
  );
  return state === "filtered" ? (
    <Tooltip content={FILTERED_HELP} side="top">
      {badge}
    </Tooltip>
  ) : (
    badge
  );
}

/** The host cell of a grouped listing: the first row of a host carries its open count. */
function HostCell({ host, first, open }: { host: string; first: boolean; open: number }) {
  if (!first) return <span className="port-scan__host port-scan__host--repeat">{host}</span>;
  return (
    <span className="port-scan__host">
      <span className="port-scan__host-name">{host}</span>
      <span className="port-scan__host-open" data-testid="port-scanner-host-open">
        {open} open
      </span>
    </span>
  );
}

/** Port check diagnostic tab content. */
export function PortScannerPanel({ prefillHost, prefillPorts }: PortScannerPanelProps) {
  const [host, setHost] = useState(prefillHost ?? "");
  const reportRun = useReportNetworkRun();
  // The tab's own run location (#6878); a plain tab follows "Run on".
  const runLocation = useTabRunLocation();
  const [ports, setPorts] = useState(prefillPorts || "22,80,443,8080,8443");
  const [timeoutMs, setTimeoutMs] = useState<number | "">(2000);
  const [concurrency, setConcurrency] = useState<number | "">(100);
  // Results in arrival ("response") order, plus the same rows kept in address
  // order (host numerically, then port) as they stream in (#5067).
  const [results, setResults] = useState<ScanRow[]>([]);
  const [resultsByAddress, setResultsByAddress] = useState<ScanRow[]>([]);
  const { order, setOrder } = useHostOrder();
  // The "Show" filter: null follows the default for the scanned target (open
  // only for a CIDR range, all for one host) until the user picks one (#6834).
  const [showChoice, setShowChoice] = useState<PortScanShow | null>(null);
  const [scanTarget, setScanTarget] = useState("");
  const [summary, setSummary] = useState<PortScanSummary | null>(null);
  const [warnOpen, setWarnOpen] = useState(false);
  // Local, deferred opt-out state — committed to settings only on confirm,
  // discarded on cancel (honours the ConfirmDialog checkbox contract).
  const [dontWarnAgain, setDontWarnAgain] = useState(false);

  // Persisted "warn before a large scan" preference. Defaults to true when
  // unset; the dialog's opt-out flips it off, re-enabled from General settings.
  const settings = useProjectedSettings();
  const warnLargeScan = settings.warnLargePortScan;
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
  const portsError = ports.trim() ? null : "Enter at least one port";
  const fieldsValid = !hostError && !portsError && !timeoutError && !concurrencyError;
  // Where it runs must be able to take the run (#8337).
  const runPlace = useRunLocationReady("port-scanner");
  const canRun = fieldsValid && runPlace.ready;

  // Warn before a very large scan. The estimate factors in the CIDR host-count
  // as well as the port count, so a small port list over a wide block still
  // trips the warning. Recomputed only when the host/ports inputs change.
  const probeEstimate = useMemo(() => estimateScanProbes(host, ports), [host, ports]);

  const subscribe = useCallback(async ({ forTask, register, finish }: NetworkTaskContext) => {
    register(
      await onScanResult((p) =>
        forTask(p.taskId, () => {
          const row = { host: p.host, port: p.port, state: p.state, latencyMs: p.latencyMs };
          setResults((prev) => [...prev, row]);
          setResultsByAddress((prev) => insertSortedByHost(prev, row, scanRowHost, byPort));
        })
      )
    );
    register(
      await onScanComplete((p) =>
        forTask(p.taskId, () => {
          setSummary(p.summary);
          finish("completed");
        })
      )
    );
    register(
      await onScanError((p) =>
        forTask(p.taskId, () => {
          finish("error", p.error, p.code);
        })
      )
    );
  }, []);

  const { status, error, errorCode, run, stop } = useNetworkTask({
    logScope: "port_scanner",
    start: useCallback(() => {
      reportRun(host);
      return networkPortScan(host, ports, Number(timeoutMs), Number(concurrency), runLocation);
    }, [host, ports, timeoutMs, concurrency, reportRun, runLocation]),
    cancel: networkPortScanCancel,
    onReset: useCallback(() => {
      setResults([]);
      setResultsByAddress([]);
      setSummary(null);
      setScanTarget(host);
    }, [host]),
    subscribe,
  });

  const handleRun = useCallback(async () => {
    if (!canRun) return;
    // Skip the warning when the user previously opted out (warnLargePortScan
    // === false); the scan then starts directly. Unset defaults to warning.
    if (probeEstimate > LARGE_SCAN_THRESHOLD && warnLargeScan !== false) {
      setWarnOpen(true);
      return;
    }
    await run();
  }, [canRun, probeEstimate, warnLargeScan, run]);

  const handleConfirmLargeScan = useCallback(async () => {
    // Deferred opt-out: persist only when confirmed with the box ticked.
    if (dontWarnAgain) {
      void updateSettingsWith((s) => ({ ...s, warnLargePortScan: false }));
    }
    setDontWarnAgain(false);
    setWarnOpen(false);
    await run();
  }, [dontWarnAgain, updateSettingsWith, run]);

  const handleCancelLargeScan = useCallback(() => {
    setDontWarnAgain(false);
    setWarnOpen(false);
  }, []);

  // Only show the Host column when results span more than one host
  // (single-host scans look cleaner without it). Memoised because results
  // can grow to tens of thousands of rows on a CIDR-range scan.
  const showHostColumn = useMemo(() => new Set(results.map((r) => r.host)).size > 1, [results]);

  const columns = showHostColumn
    ? [
        { key: "host", label: "Host" },
        { key: "port", label: "Port" },
        { key: "service", label: "Service" },
        { key: "state", label: "State" },
        { key: "latencyMs", label: "Latency" },
      ]
    : [
        { key: "port", label: "Port" },
        { key: "service", label: "Service" },
        { key: "state", label: "State" },
        { key: "latencyMs", label: "Latency" },
      ];

  const show = showChoice ?? defaultPortScanShow(scanTarget || host);
  const displayed = order === "address" ? resultsByAddress : results;
  const shown = useMemo(() => filterPortScanRows(displayed, show), [displayed, show]);
  // A multi-host scan lists each host's rows together, its first row carrying
  // the host's open count (#6834).
  const grouped = useMemo(
    () =>
      showHostColumn
        ? groupPortScanRows(shown, results)
        : shown.map((row) => ({ row, firstOfHost: true, hostOpen: 0 })),
    [shown, results, showHostColumn]
  );
  const formattedRows = useMemo(
    () =>
      grouped.map(({ row: r, firstOfHost, hostOpen }) => ({
        host: <HostCell host={r.host} first={firstOfHost} open={hostOpen} />,
        port: r.port,
        service: serviceForPort(r.port),
        state: <PortStateBadge state={r.state} />,
        latencyMs: formatLatencyMs(r.latencyMs),
      })),
    [grouped]
  );
  // The scan rows in table order, for each row's actions (#6833).
  const shownRows = useMemo(() => grouped.map(({ row }) => row), [grouped]);
  const hiddenCount = displayed.length - shown.length;
  const showsFiltered = useMemo(() => shown.some((r) => r.state === "filtered"), [shown]);

  // Live open-port tally so the running footer surfaces progress, not just the
  // number of ports checked.
  const liveOpen = useMemo(() => results.filter((r) => r.state === "open").length, [results]);

  const handleExport = useCallback(async () => {
    await exportNetworkResults(`port-scan-${host || "results"}`, portScanResultsToCsv(displayed));
  }, [host, displayed]);

  const footer = summary
    ? `Scanned ${summary.total} ports in ${(summary.elapsedMs / 1000).toFixed(1)}s — ${summary.open} open, ${summary.closed} closed, ${summary.filtered} filtered${status === "canceled" ? " (scan canceled)" : ""}`
    : status === "running"
      ? `Scanning… ${results.length} checked, ${liveOpen} open`
      : null;
  // Copy holds what Export writes (#7087), after the summary.
  const copyText = () =>
    resultsToText([`Port check ${host} · ports ${ports}`, footer], portScanResultsTable(displayed));

  // Record every finished scan to the local history.
  // The tab shows whether the run is going, done or failed (#7088).
  useReportNetworkRunState(status);
  useRecordRunOnFinish("port-scanner", status, () => ({
    params: {
      host,
      ports,
      timeoutMs: timeoutMs === "" ? null : timeoutMs,
      concurrency: concurrency === "" ? null : concurrency,
    },
    summary: summary
      ? `${summary.open} open, ${summary.closed} closed, ${summary.filtered} filtered of ${summary.total} ports`
      : `${results.length} checked, ${liveOpen} open`,
    table: portScanResultsTable(resultsByAddress),
    error,
  }));

  const requestRerun = useRerunAfterUpdate(handleRun);
  const handleRerun = useCallback(
    (past: NetworkToolRun) => {
      setHost(paramString(past, "host"));
      setPorts(paramString(past, "ports"));
      setTimeoutMs(paramNumber(past, "timeoutMs"));
      setConcurrency(paramNumber(past, "concurrency"));
      requestRerun();
    },
    [requestRerun]
  );

  return (
    <form className="network-panel" data-testid="port-scanner-panel">
      <NetworkPanelHeader title={NETWORK_TOOL_TAB_LABEL["port-scanner"]} />

      <div className="network-panel__form">
        <Field
          className="network-panel__field"
          label="Host / CIDR"
          htmlFor="port-scanner-host"
          error={hostShown ?? undefined}
        >
          <Input
            ref={hostRef}
            id="port-scanner-host"
            value={host}
            onChange={(e) => {
              setHost(e.target.value);
              markHostEdited();
            }}
            placeholder="192.168.1.1, 10.0.0.0/24, example.com"
            error={!!hostShown}
            data-testid="port-scanner-host"
          />
        </Field>
        <Field
          className="network-panel__field"
          label="Ports"
          htmlFor="port-scanner-ports"
          error={portsError ?? undefined}
        >
          <Input
            id="port-scanner-ports"
            value={ports}
            onChange={(e) => setPorts(e.target.value)}
            placeholder="22,80,443,8080-8090"
            error={!!portsError}
            data-testid="port-scanner-ports"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Timeout (ms)"
          htmlFor="port-scanner-timeout"
          error={timeoutError ?? undefined}
        >
          <NumberInput
            id="port-scanner-timeout"
            value={timeoutMs}
            onValueChange={setTimeoutMs}
            error={!!timeoutError}
            data-testid="port-scanner-timeout"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Concurrency"
          htmlFor="port-scanner-concurrency"
          error={concurrencyError ?? undefined}
        >
          <NumberInput
            id="port-scanner-concurrency"
            value={concurrency}
            onValueChange={setConcurrency}
            error={!!concurrencyError}
            data-testid="port-scanner-concurrency"
          />
        </Field>
        <HostOrderField
          id="port-scanner-order"
          order={order}
          onChange={setOrder}
          data-testid="port-scanner-order"
        />
        <Field
          className="network-panel__field network-panel__field--small"
          label="Show"
          htmlFor="port-scanner-show"
        >
          <Select
            id="port-scanner-show"
            value={show}
            onChange={(value) => setShowChoice(value === "open" ? "open" : "all")}
            options={SHOW_OPTIONS}
            aria-label="Results to show"
            data-testid="port-scanner-show"
          />
        </Field>
        <div className="network-panel__actions network-panel__actions--run">
          <Button
            variant="secondary"
            size="sm"
            icon={<ExportIcon size={ICON_SIZE.sm} />}
            disabled={results.length === 0}
            onClick={handleExport}
            data-testid="port-scanner-export"
          >
            Export
          </Button>
          <CopyResultsButton
            getText={copyText}
            disabled={results.length === 0}
            data-testid="port-scanner-copy"
          />
          {status === "running" ? (
            <Button
              variant="danger"
              size="sm"
              icon={<StopIcon size={ICON_SIZE.sm} />}
              pendingLabel="Stopping…"
              errorToast={false}
              onClick={stop}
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
              data-testid="port-scanner-run"
            >
              Start
            </Button>
          )}
        </div>
      </div>

      {error && <NetworkToolError error={error} code={errorCode} tool="port-scanner" host={host} />}

      {(hiddenCount > 0 || showsFiltered) && (
        <div className="port-scan__note" data-testid="port-scanner-note">
          {hiddenCount > 0 && (
            <span data-testid="port-scanner-hidden">
              {shown.length === 0 && status !== "running" ? "No open ports. " : ""}
              {hiddenCount.toLocaleString(resolveUiLocale())} closed or filtered{" "}
              {hiddenCount === 1 ? "result" : "results"} hidden.{" "}
              <Button
                variant="link"
                size="xs"
                onClick={() => setShowChoice("all")}
                data-testid="port-scanner-show-all"
              >
                Show all
              </Button>
            </span>
          )}
          {showsFiltered && (
            <span className="port-scan__legend">
              <ShieldAlert size={ICON_SIZE.sm} aria-hidden="true" />
              Filtered means no answer: a firewall probably drops it.
            </span>
          )}
        </div>
      )}

      <DiagnosticResultsTable
        columns={columns}
        rows={formattedRows}
        rowTestIdPrefix="port-scanner-result"
        footerTestId="port-scanner-footer"
        rowActions={(i) => {
          const r = shownRows[i];
          return r ? portScanRowActions(r.host, r.port, r.state) : [];
        }}
        rowCopies={(i) => {
          const r = shownRows[i];
          return r
            ? rowCopies(portScanResultsTable([r]).rows[0], { id: "address", text: r.host })
            : [];
        }}
        rowLabel={(i) => (shownRows[i] ? `${shownRows[i].host} port ${shownRows[i].port}` : "")}
        footer={footer}
      />

      <NetworkToolHistory
        tool="port-scanner"
        onRerun={handleRerun}
        rerunDisabled={status === "running"}
      />

      <ConfirmDialog
        open={warnOpen}
        title="Large scan"
        variant="warn"
        description="Confirm before starting a scan that may take a while."
        message={`This scan will probe about ${probeEstimate.toLocaleString(resolveUiLocale())} host/port combinations and may take several minutes. Continue?`}
        confirmLabel="Start scan"
        confirmVariant="primary"
        testIdBase="port-scan-warn"
        data-testid="port-scan-warn-modal"
        dontAskAgain={{
          checked: dontWarnAgain,
          onChange: setDontWarnAgain,
          label: "Don't warn again",
        }}
        onConfirm={handleConfirmLargeScan}
        onCancel={handleCancelLargeScan}
      />
    </form>
  );
}
