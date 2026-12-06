import { useState, useCallback, useMemo } from "react";
import { Play, StopCircle } from "lucide-react";
import { ExportIcon } from "@/components/ui/transferIcons";
import { Button, ConfirmDialog, Field, Input, NumberInput } from "@/components/ui";
import { exportNetworkResults, portScanResultsTable, portScanResultsToCsv } from "./exportResults";
import { NetworkToolHistory } from "./NetworkToolHistory";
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
import { validateHost, validateIntRange } from "@/utils/fieldValidation";
import { estimateScanProbes } from "@/utils/scanEstimate";
import { useNetworkTask, type NetworkTaskContext } from "@/hooks/useNetworkTask";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { insertSortedByHost } from "@/utils/hostSort";
import { HostOrderField } from "./HostOrderField";
import { useHostOrder } from "./useHostOrder";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Probe count above which the scanner warns before starting. */
const LARGE_SCAN_THRESHOLD = 1000;

interface PortScannerPanelProps {
  prefillHost?: string;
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

/** Port Scanner diagnostic tab content. */
export function PortScannerPanel({ prefillHost }: PortScannerPanelProps) {
  const [host, setHost] = useState(prefillHost ?? "");
  const [ports, setPorts] = useState("22,80,443,8080,8443");
  const [timeoutMs, setTimeoutMs] = useState<number | "">(2000);
  const [concurrency, setConcurrency] = useState<number | "">(100);
  // Results in arrival ("response") order, plus the same rows kept in address
  // order (host numerically, then port) as they stream in (#5067).
  const [results, setResults] = useState<ScanRow[]>([]);
  const [resultsByAddress, setResultsByAddress] = useState<ScanRow[]>([]);
  const { order, setOrder } = useHostOrder();
  const [summary, setSummary] = useState<PortScanSummary | null>(null);
  const [warnOpen, setWarnOpen] = useState(false);
  // Local, deferred opt-out state — committed to settings only on confirm,
  // discarded on cancel (honours the ConfirmDialog checkbox contract).
  const [dontWarnAgain, setDontWarnAgain] = useState(false);

  // Persisted "warn before a large scan" preference. Defaults to true when
  // unset; the dialog's opt-out flips it off, re-enabled from General settings.
  const settings = useProjectedSettings();
  const warnLargeScan = settings.warnLargePortScan;
  const updateSettings = useAppStore((s) => s.updateSettings);

  const hostRef = useAutofocusSelect<HTMLInputElement>();

  const timeoutError = validateIntRange(timeoutMs, { min: 1, max: 600_000, label: "Timeout" });
  const concurrencyError = validateIntRange(concurrency, {
    min: 1,
    max: 2000,
    label: "Concurrency",
  });
  const hostError = validateHost(host);
  const portsError = ports.trim() ? null : "Enter at least one port";
  const canRun = !hostError && !portsError && !timeoutError && !concurrencyError;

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
          finish("error", p.error);
        })
      )
    );
  }, []);

  const { status, error, run, stop } = useNetworkTask({
    logScope: "port_scanner",
    start: useCallback(
      () => networkPortScan(host, ports, Number(timeoutMs), Number(concurrency)),
      [host, ports, timeoutMs, concurrency]
    ),
    cancel: networkPortScanCancel,
    onReset: useCallback(() => {
      setResults([]);
      setResultsByAddress([]);
      setSummary(null);
    }, []),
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
      void updateSettings({ ...settings, warnLargePortScan: false });
    }
    setDontWarnAgain(false);
    setWarnOpen(false);
    await run();
  }, [dontWarnAgain, settings, updateSettings, run]);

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
        { key: "state", label: "State" },
        { key: "latencyMs", label: "Latency" },
      ]
    : [
        { key: "port", label: "Port" },
        { key: "state", label: "State" },
        { key: "latencyMs", label: "Latency" },
      ];

  const displayed = order === "address" ? resultsByAddress : results;
  const formattedRows = displayed.map((r) => ({
    host: r.host,
    port: r.port,
    state: r.state,
    latencyMs: formatLatencyMs(r.latencyMs),
  }));

  // Live open-port tally so the running footer surfaces progress, not just the
  // number of ports checked.
  const liveOpen = useMemo(() => results.filter((r) => r.state === "open").length, [results]);

  const handleExport = useCallback(async () => {
    await exportNetworkResults(`port-scan-${host || "results"}`, portScanResultsToCsv(displayed));
  }, [host, displayed]);

  // Record every finished scan to the local history (PROD-032).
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
      <div className="network-panel__header">
        <span className="network-panel__title">Port scanner</span>
      </div>

      <div className="network-panel__form">
        <Field
          className="network-panel__field"
          label="Host / CIDR"
          htmlFor="port-scanner-host"
          error={hostError ?? undefined}
        >
          <Input
            ref={hostRef}
            id="port-scanner-host"
            value={host}
            onChange={(e) => setHost(e.target.value)}
            placeholder="192.168.1.1, 10.0.0.0/24, example.com"
            error={!!hostError}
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
          {status === "running" ? (
            <Button
              variant="danger"
              size="sm"
              icon={<StopCircle size={ICON_SIZE.sm} />}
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
              type="submit"
              disabled={!canRun}
              onClick={handleRun}
              data-testid="port-scanner-run"
            >
              Start
            </Button>
          )}
        </div>
      </div>

      {error && <div className="network-panel__error">{error}</div>}

      <DiagnosticResultsTable
        columns={columns}
        rows={formattedRows}
        rowTestIdPrefix="port-scanner-result"
        footerTestId="port-scanner-footer"
        footer={
          summary
            ? `Scanned ${summary.total} ports in ${(summary.elapsedMs / 1000).toFixed(1)}s — ${summary.open} open, ${summary.closed} closed, ${summary.filtered} filtered${status === "canceled" ? " (scan canceled)" : ""}`
            : status === "running"
              ? `Scanning… ${results.length} checked, ${liveOpen} open`
              : null
        }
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
