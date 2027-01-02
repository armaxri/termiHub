import { useState, useCallback } from "react";
import { Play } from "lucide-react";
import { ExportIcon } from "@/components/ui/transferIcons";
import { Button, Field, Input, NumberInput, Tooltip, StopIcon } from "@/components/ui";
import { NetworkToolError } from "./NetworkToolError";
import { exportNetworkResults, tracerouteHopsTable, tracerouteHopsToCsv } from "./exportResults";
import { NetworkToolHistory } from "./NetworkToolHistory";
import { CopyResultsButton } from "./CopyResultsButton";
import { resultsToText, rowCopies } from "./copyResults";
import { paramNumber, paramString, useRecordRunOnFinish, useRerunAfterUpdate } from "./runHistory";
import {
  networkTraceroute,
  networkTracerouteCancel,
  onTracerouteHop,
  onTracerouteComplete,
  onTracerouteError,
} from "@/services/networkApi";
import type { NetworkToolRun, TracerouteHop } from "@/types/network";
import { DiagnosticResultsTable, type ResultColumn } from "./DiagnosticResultsTable";
import { BreakableHost } from "./BreakableHost";
import { hopRowActions } from "@/utils/networkToolActions";
import { useReportNetworkRunState } from "./networkToolRunState";
import { useReportNetworkRun, useTabRunLocation } from "./networkToolTab";
import { useRunLocationReady } from "./useRunLocationReady";
import { validateHost, validateIntRange } from "@/utils/fieldValidation";
import { useAutofocusSelect } from "@/hooks/useAutofocusSelect";
import { useNetworkTask, type NetworkTaskContext } from "@/hooks/useNetworkTask";
import {
  NO_REPLY_LABEL,
  NO_REPLY_TOOLTIP,
  hopRouterLabel,
  hopRouterName,
  traceOutcome,
} from "./tracerouteText";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { NetworkPanelHeader } from "./NetworkPanelHeader";
import { NetworkRunProgress } from "./NetworkRunProgress";
import { runProgressText, stoppedText } from "./runProgress";
import { useEditedFieldError } from "./useEditedFieldError";
interface TraceroutePanelProps {
  prefillHost?: string;
}

/** Traceroute diagnostic tab content. */
export function TraceroutePanel({ prefillHost }: TraceroutePanelProps) {
  const [host, setHost] = useState(prefillHost ?? "");
  const reportRun = useReportNetworkRun();
  // The tab's own run location (#6878); a plain tab follows "Run on".
  const runLocation = useTabRunLocation();
  const [maxHops, setMaxHops] = useState<number | "">(30);
  const [hops, setHops] = useState<TracerouteHop[]>([]);
  // What the last run traced, so editing the form afterwards does not rewrite
  // the finished run's footer.
  const [ran, setRan] = useState<{ host: string; maxHops: number }>({ host: "", maxHops: 30 });

  const hostRef = useAutofocusSelect<HTMLInputElement>();

  const maxHopsError = validateIntRange(maxHops, { min: 1, max: 255, label: "Max hops" });
  const hostError = validateHost(host);
  // Shown only once the user edits the field, never on a fresh or restored tab (#8113).
  const { shown: hostShown, markEdited: markHostEdited } = useEditedFieldError(hostError);
  const fieldsValid = !hostError && !maxHopsError;
  // Where it runs must be able to take the run (#8337).
  const runPlace = useRunLocationReady("traceroute");
  const canRun = fieldsValid && runPlace.ready;

  const subscribe = useCallback(async ({ forTask, register, finish }: NetworkTaskContext) => {
    register(
      await onTracerouteHop((p) =>
        forTask(p.taskId, () => {
          setHops((prev) => [...prev, p.hop]);
        })
      )
    );
    register(
      await onTracerouteComplete((p) =>
        forTask(p.taskId, () => {
          finish("completed");
        })
      )
    );
    register(
      await onTracerouteError((p) =>
        forTask(p.taskId, () => {
          finish("error", p.error, p.code);
        })
      )
    );
  }, []);

  const { status, error, errorCode, run, stop } = useNetworkTask({
    logScope: "traceroute",
    stopFailedTitle: "Couldn't stop the trace",
    start: useCallback(() => {
      setRan({ host, maxHops: Number(maxHops) });
      reportRun(host);
      return networkTraceroute(host, Number(maxHops), runLocation);
    }, [host, maxHops, reportRun, runLocation]),
    cancel: networkTracerouteCancel,
    onReset: useCallback(() => setHops([]), []),
    subscribe,
  });
  // Start, Enter and a history re-run go through the same guard (#8337).
  const handleRun = useCallback(async () => {
    if (!canRun) return;
    await run();
  }, [canRun, run]);

  const handleExport = useCallback(async () => {
    await exportNetworkResults(`traceroute-${host || "results"}`, tracerouteHopsToCsv(hops));
  }, [host, hops]);

  // The column keeps the `ip` key: the live suite addresses its cells by it.
  const columns: ResultColumn[] = [
    { key: "hop", label: "Hop", fit: "nowrap" },
    { key: "ip", label: "Router", fit: "wrap" },
    { key: "rtt1", label: "RTT 1", fit: "nowrap" },
    { key: "rtt2", label: "RTT 2", fit: "nowrap" },
    { key: "rtt3", label: "RTT 3", fit: "nowrap" },
  ];

  const formattedRows = hops.map((h) => ({
    hop: h.hop,
    ip: routerCell(h),
    rtt1: h.rttMs[0] != null ? `${h.rttMs[0].toFixed(1)}ms` : "—",
    rtt2: h.rttMs[1] != null ? `${h.rttMs[1].toFixed(1)}ms` : "—",
    rtt3: h.rttMs[2] != null ? `${h.rttMs[2].toFixed(1)}ms` : "—",
  }));

  // Hop N of the limit (#9210); no time left, as the route usually ends sooner.
  const hopProgress = { done: hops.length, total: ran.maxHops, secondsLeft: null };
  const outcome = traceOutcome(hops, ran.host, ran.maxHops);
  const hopCount = `${hops.length} hop${hops.length === 1 ? "" : "s"}`;
  const footer =
    status === "completed"
      ? outcome
      : status === "canceled"
        ? stoppedText("Trace", hops.length, "hop")
        : status === "running"
          ? runProgressText("Tracing… hop", hopProgress, { upTo: true })
          : null;
  // The hops as text (#7087): the same table the export and history use.
  const hopsTable = tracerouteHopsTable(hops);
  const copyText = () => resultsToText([`Traceroute ${ran.host || host}`, footer], hopsTable);

  // Record every finished run to the local history.
  // The tab shows whether the run is going, done or failed (#7088).
  useReportNetworkRunState(status);
  useRecordRunOnFinish("traceroute", status, () => ({
    params: { host, maxHops: maxHops === "" ? null : maxHops },
    summary: status === "completed" ? outcome : hopCount,
    table: hopsTable,
    error,
  }));

  const requestRerun = useRerunAfterUpdate(handleRun);
  const handleRerun = useCallback(
    (past: NetworkToolRun) => {
      setHost(paramString(past, "host"));
      setMaxHops(paramNumber(past, "maxHops"));
      requestRerun();
    },
    [requestRerun]
  );

  return (
    <form className="network-panel" data-testid="traceroute-panel">
      <NetworkPanelHeader title="Traceroute" />

      <div className="network-panel__form">
        <Field
          className="network-panel__field"
          label="Host"
          htmlFor="traceroute-host"
          error={hostShown ?? undefined}
        >
          <Input
            ref={hostRef}
            id="traceroute-host"
            value={host}
            onChange={(e) => {
              setHost(e.target.value);
              markHostEdited();
            }}
            placeholder="example.com"
            error={!!hostShown}
            data-testid="traceroute-host"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Max hops"
          htmlFor="traceroute-max-hops"
          error={maxHopsError ?? undefined}
        >
          <NumberInput
            id="traceroute-max-hops"
            value={maxHops}
            onValueChange={setMaxHops}
            error={!!maxHopsError}
            data-testid="traceroute-max-hops"
          />
        </Field>
        <div className="network-panel__actions network-panel__actions--run">
          <Button
            variant="secondary"
            size="sm"
            icon={<ExportIcon size={ICON_SIZE.sm} />}
            disabled={hops.length === 0}
            onClick={handleExport}
            data-testid="traceroute-export"
          >
            Export
          </Button>
          <CopyResultsButton
            getText={copyText}
            disabled={hops.length === 0}
            data-testid="traceroute-copy"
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
              data-testid="traceroute-stop"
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
              data-testid="traceroute-run"
            >
              Start
            </Button>
          )}
        </div>
      </div>

      {error && <NetworkToolError error={error} code={errorCode} tool="traceroute" host={host} />}
      {status === "running" && (
        <NetworkRunProgress
          progress={hopProgress}
          label="Traceroute progress"
          determinate={false}
          data-testid="traceroute-progress"
        />
      )}

      <DiagnosticResultsTable
        columns={columns}
        rows={formattedRows}
        rowTestIdPrefix="traceroute-hop"
        cellTestIds
        rowActions={(i) => hopRowActions(hops[i]?.ip)}
        rowCopies={(i) => rowCopies(hopsTable.rows[i], { id: "address", text: hops[i]?.ip })}
        rowLabel={(i) => `hop ${hops[i]?.hop ?? i + 1}`}
        footerTestId="traceroute-footer"
        footer={footer}
      />

      <NetworkToolHistory
        tool="traceroute"
        onRerun={handleRerun}
        rerunDisabled={status === "running"}
      />
    </form>
  );
}

/**
 * The Router cell (#6835): the name with its address on a second line (#10078),
 * the bare address when the router has no name, or "No reply" with a note that
 * a silent router is normal. Names and addresses break only at dots.
 */
function routerCell(hop: TracerouteHop) {
  const label = hopRouterLabel(hop);
  if (label == null) {
    return (
      <Tooltip content={NO_REPLY_TOOLTIP} side="top">
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- focusable so a keyboard user can open its tooltip (WCAG 1.4.13); the tooltip becomes its description */}
        <span className="network-panel__no-reply" tabIndex={0}>
          {NO_REPLY_LABEL}
        </span>
      </Tooltip>
    );
  }
  const name = hopRouterName(hop);
  if (!name) return <BreakableHost text={label} />;
  return (
    <span className="network-panel__router">
      <span className="network-panel__router-name">
        <BreakableHost text={name} />
      </span>
      <span className="network-panel__router-ip">
        <BreakableHost text={hop.ip ?? ""} />
      </span>
    </span>
  );
}
