import { useState, useEffect, useCallback, useRef } from "react";
import { LoaderCircle, Play } from "lucide-react";
import { ExportIcon } from "@/components/ui/transferIcons";
import { Button, Field, Input, NumberInput, StopIcon } from "@/components/ui";
import { TcpFallbackNotice } from "./TcpFallbackNotice";
import { NetworkToolError } from "./NetworkToolError";
import { exportNetworkResults, pingResultsTable, pingResultsToCsv } from "./exportResults";
import { NetworkToolHistory } from "./NetworkToolHistory";
import { CopyResultsButton } from "./CopyResultsButton";
import { pingStatsLines, resultsToText } from "./copyResults";
import { useReportNetworkRunState } from "./networkToolRunState";
import { useReportNetworkRun, useTabRunLocation } from "./networkToolTab";
import { paramNumber, paramString, useRecordRunOnFinish, useRerunAfterUpdate } from "./runHistory";
import { useAutofocusSelect } from "@/hooks/useAutofocusSelect";
import { useListenerGroup } from "@/hooks/useTauriListener";
import { createTaskEventGate, type TaskEventGate } from "@/hooks/taskEventGate";
import { reportStopFailed } from "@/hooks/useNetworkTask";
import {
  networkPingStart,
  networkPingStop,
  onPingResult,
  onPingComplete,
  onPingError,
} from "@/services/networkApi";
import type { PingResult, PingStats, DiagnosticStatus, NetworkToolRun } from "@/types/network";
import { LatencyChart } from "./LatencyChart";
import {
  MAX_KEPT_PING_REPLIES,
  PING_CHART_WINDOW,
  appendPingReply,
  pingTruncationNote,
} from "./pingReplies";
import { deriveLivePingStats, pingRunningText } from "./pingStats";
import { stoppedText } from "./runProgress";
import { validateHost, validateIntRange } from "@/utils/fieldValidation";
import { errorMessage } from "@/utils/errorMessage";
import { parseBackendError } from "@/utils/backendErrorCode";
import { frontendLog } from "@/utils/frontendLog";
import { formatLatencyMs } from "@/utils/formatters";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { NetworkPanelHeader } from "./NetworkPanelHeader";
import { useEditedFieldError } from "./useEditedFieldError";
import { useRunLocationReady } from "./useRunLocationReady";
interface PingPanelProps {
  prefillHost?: string;
}

/**
 * Ping diagnostic tab content.
 *
 * Unlike the Traceroute and Port Scanner panels (which share the
 * `useNetworkTask` hook), Ping keeps its own listener wiring: it must keep
 * listening after the user hits Stop to receive the backend's final
 * `network-ping-complete` event (which carries the closing stats and the
 * `canceled` flag), and it juggles several result streams (results / stats /
 * tcpFallback). The hook's stop tears listeners down immediately, so migrating
 * Ping would drop those final stats.
 */
export function PingPanel({ prefillHost }: PingPanelProps) {
  const [host, setHost] = useState(prefillHost ?? "");
  const [intervalMs, setIntervalMs] = useState<number | "">(1000);
  const [count, setCount] = useState<number | "">(""); // empty = infinite
  const [status, setStatus] = useState<DiagnosticStatus>("idle");
  // Every reply of the run (up to MAX_KEPT_PING_REPLIES) for Export, Copy and
  // the history; only the chart is windowed (#9809). Kept in a ref and grown in
  // place, with `replyCount` (every reply received this run) driving renders.
  const repliesRef = useRef<PingResult[]>([]);
  const [replyCount, setReplyCount] = useState(0);
  const [stats, setStats] = useState<PingStats | null>(null);
  const [tcpFallback, setTcpFallback] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The failure's machine slug (#6846), read with `error`.
  const [errorCode, setErrorCode] = useState<string | null>(null);
  // What the running ping targets, as started (#7088): edits to the form while
  // it runs do not change what the running line says.
  const [runTarget, setRunTarget] = useState<{ host: string; count: number | null } | null>(null);

  const hostRef = useAutofocusSelect<HTMLInputElement>();
  const reportRun = useReportNetworkRun();
  // The tab's own run location (#6878); a plain tab follows "Run on".
  const runLocation = useTabRunLocation();

  const taskIdRef = useRef<string | null>(null);
  // The listeners are registered from the Start click, not an effect; the group
  // unlistens them on unmount, including one whose registration is still pending
  // (#4576).
  const listeners = useListenerGroup();
  // Bumped by every Start, so a start that resolves after a newer one began (or
  // after unmount) can tell it is stale and stop its own task (#4576).
  const runRef = useRef(0);
  // Routes events to the run that owns them (#6362); one gate per Start.
  const gateRef = useRef<TaskEventGate | null>(null);

  // Tear down listeners and forget the active task; the session is over.
  const endSession = useCallback(() => {
    gateRef.current?.close();
    gateRef.current = null;
    listeners.release();
    taskIdRef.current = null;
  }, [listeners]);

  // Inline validation of the numeric fields. Blocks Start while invalid.
  const intervalError = validateIntRange(intervalMs, {
    min: 1,
    max: 3_600_000,
    label: "Interval",
  });
  const countError = validateIntRange(count, {
    min: 1,
    max: 1_000_000,
    label: "Count",
    allowEmpty: true,
  });
  const hostError = validateHost(host);
  // Shown only once the user edits the field, never on a fresh or restored tab (#8113).
  const { shown: hostShown, markEdited: markHostEdited } = useEditedFieldError(hostError);
  const fieldsValid = !hostError && !intervalError && !countError;
  // Where it runs must be able to take the run (#8337).
  const runPlace = useRunLocationReady("ping");
  const canStart = fieldsValid && runPlace.ready;

  const handleStart = useCallback(async () => {
    if (!canStart) return;

    reportRun(host);
    setRunTarget({ host: host.trim(), count: count === "" ? null : Number(count) });
    setStatus("running");
    repliesRef.current = [];
    setReplyCount(0);
    setStats(null);
    setTcpFallback(false);
    setError(null);
    endSession();
    const run = ++runRef.current;
    const isStale = () => listeners.isDisposed() || runRef.current !== run;

    // Events are routed by task id. Until networkPingStart returns the id is
    // unknown, so the gate buffers events and then replays only this task's:
    // an early event of our own task isn't dropped (the listeners-before-start
    // race), and a late complete/error of an earlier task can't end this run
    // (#6362). The gate stays bound after Stop so the canceled-complete lands.
    const gate = createTaskEventGate();
    gateRef.current = gate;

    try {
      // Register listeners BEFORE starting so a fast failure (e.g. a cached DNS
      // miss that errors instantly) can't fire network-ping-error before we are
      // listening — which previously left the panel stuck on "running".
      const resultHeld = await listeners.attach(() =>
        onPingResult((payload) =>
          gate.deliver(payload.taskId, () => {
            const result = payload.result;
            if (result.tcpFallback) setTcpFallback(true);
            appendPingReply(repliesRef.current, result, MAX_KEPT_PING_REPLIES);
            setReplyCount((n) => n + 1);
          })
        )
      );
      if (!resultHeld) return;

      const completeHeld = await listeners.attach(() =>
        onPingComplete((payload) =>
          gate.deliver(payload.taskId, () => {
            frontendLog(
              "ping_panel",
              `ping ${payload.taskId} ended (${payload.canceled ? "canceled" : "completed"})`
            );
            setStats(payload.stats);
            setStatus(payload.canceled ? "canceled" : "completed");
            endSession();
          })
        )
      );
      if (!completeHeld) return;

      // A fatal error (e.g. DNS failure) ends the session backend-side without
      // a complete event; reflect it so the panel doesn't stay stuck "running".
      const errorHeld = await listeners.attach(() =>
        onPingError((payload) =>
          gate.deliver(payload.taskId, () => {
            frontendLog("ping_panel", `ping ${payload.taskId} failed: ${payload.error}`);
            setError(payload.error);
            setErrorCode(payload.code ?? null);
            setStatus("error");
            endSession();
          })
        )
      );
      if (!errorHeld) return;

      const taskId = await networkPingStart(
        host,
        Number(intervalMs),
        count !== "" ? Number(count) : undefined,
        runLocation
      );
      if (isStale()) {
        // The panel unmounted or a newer run started while this one was
        // starting; nothing will ever stop this task, so stop it now.
        void networkPingStop(taskId).catch((err: unknown) =>
          frontendLog("ping_panel", `stop stale ping ${taskId} failed: ${errorMessage(err)}`)
        );
        return;
      }
      taskIdRef.current = taskId;
      // Replays this task's early events; a replayed complete/error ends the
      // session (and clears taskIdRef) right here.
      gate.bind(taskId);
    } catch (err) {
      if (isStale()) return;
      const failure = parseBackendError(err);
      setError(failure.message);
      setErrorCode(failure.code ?? null);
      setStatus("error");
      endSession();
      frontendLog("ping_panel", `Ping failed: ${errorMessage(err)}`);
    }
  }, [host, intervalMs, count, canStart, endSession, listeners, reportRun, runLocation]);

  const handleStop = useCallback(async () => {
    const taskId = taskIdRef.current;
    if (!taskId) return;
    try {
      await networkPingStop(taskId);
    } catch (err) {
      // The ping may still be running: keep it marked running and keep the
      // task, so Stop can be pressed again (#9810).
      reportStopFailed("Couldn't stop the ping", "ping_panel", err);
      return;
    }
    // The canceled complete event ends the session and shows the stopped line.
    if (taskIdRef.current === taskId) taskIdRef.current = null;
  }, []);

  const handleExport = useCallback(async () => {
    const replies = repliesRef.current;
    const note = pingTruncationNote(replies.length, replyCount);
    const csv = pingResultsToCsv(replies);
    await exportNetworkResults(`ping-${host || "results"}`, note ? `# ${note}\n${csv}` : csv);
  }, [host, replyCount]);

  // Record every finished run to the local history.
  // The tab shows whether the ping is going, done or failed (#7088).
  useReportNetworkRunState(status);
  useRecordRunOnFinish("ping", status, () => ({
    params: {
      host,
      intervalMs: intervalMs === "" ? null : intervalMs,
      count: count === "" ? null : count,
    },
    summary: stats
      ? `${stats.received}/${stats.sent} received, ${stats.lossPercent.toFixed(1)}% loss, avg ${formatLatencyMs(stats.avgMs)}`
      : `${replyCount} repl${replyCount === 1 ? "y" : "ies"}`,
    table: pingResultsTable(repliesRef.current),
    error,
  }));

  const requestRerun = useRerunAfterUpdate(handleStart);
  const handleRerun = useCallback(
    (run: NetworkToolRun) => {
      setHost(paramString(run, "host"));
      setIntervalMs(paramNumber(run, "intervalMs"));
      setCount(paramNumber(run, "count"));
      requestRerun();
    },
    [requestRerun]
  );

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      if (taskIdRef.current) {
        const taskId = taskIdRef.current;
        // Best-effort: the panel is gone, so there is no UI left to report to.
        void networkPingStop(taskId).catch((err: unknown) =>
          frontendLog("ping", `stop ping ${taskId} on unmount failed: ${errorMessage(err)}`)
        );
      }
      // The listener group releases itself on unmount.
    };
  }, []);

  const results = repliesRef.current;
  const truncationNote = pingTruncationNote(results.length, replyCount);
  const chartWindowed = results.length > PING_CHART_WINDOW;
  const latencyPoints = results.slice(-PING_CHART_WINDOW).map((r) => r.latencyMs ?? null);

  // While running, show stats derived live from the replies received so far; on
  // completion the backend's authoritative closing stats take over.
  const liveStats = status === "running" ? deriveLivePingStats(results) : null;
  const displayStats = stats ?? liveStats;
  const statsLines = displayStats ? pingStatsLines(displayStats) : null;
  const copyText = () =>
    resultsToText(
      [`Ping ${host}`, ...(statsLines ?? []), truncationNote],
      pingResultsTable(repliesRef.current)
    );

  return (
    <form className="network-panel" data-testid="ping-panel">
      <NetworkPanelHeader title="Ping" />

      <div className="network-panel__form">
        <Field
          className="network-panel__field"
          label="Host"
          htmlFor="ping-host"
          error={hostShown ?? undefined}
        >
          <Input
            ref={hostRef}
            id="ping-host"
            value={host}
            onChange={(e) => {
              setHost(e.target.value);
              markHostEdited();
            }}
            placeholder="example.com"
            error={!!hostShown}
            data-testid="ping-host"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Every (ms)"
          htmlFor="ping-interval"
          error={intervalError ?? undefined}
        >
          <NumberInput
            id="ping-interval"
            value={intervalMs}
            onValueChange={setIntervalMs}
            error={!!intervalError}
            data-testid="ping-interval"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Count"
          htmlFor="ping-count"
          error={countError ?? undefined}
        >
          <NumberInput
            id="ping-count"
            value={count}
            onValueChange={setCount}
            placeholder="Until stopped"
            error={!!countError}
            data-testid="ping-count"
          />
        </Field>
        <div className="network-panel__actions network-panel__actions--run">
          <Button
            variant="secondary"
            size="sm"
            icon={<ExportIcon size={ICON_SIZE.sm} />}
            disabled={results.length === 0}
            onClick={handleExport}
            data-testid="ping-export"
          >
            Export
          </Button>
          <CopyResultsButton
            getText={copyText}
            disabled={results.length === 0}
            data-testid="ping-copy"
          />
          {status === "running" ? (
            <Button
              variant="danger"
              size="sm"
              icon={<StopIcon size={ICON_SIZE.sm} />}
              pendingLabel="Stopping…"
              errorToast={false}
              successFlash={false}
              onClick={handleStop}
              data-testid="ping-stop"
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
              onClick={handleStart}
              data-testid="ping-start"
            >
              Start
            </Button>
          )}
        </div>
      </div>

      {status === "running" && runTarget && (
        <div className="network-panel__info network-panel__running" data-testid="ping-running">
          <LoaderCircle size={ICON_SIZE.sm} aria-hidden className="motion-essential-spinner" />
          <span>{pingRunningText(runTarget.host, runTarget.count, replyCount)}</span>
        </div>
      )}
      {status === "canceled" && (
        <div className="network-panel__info" data-testid="ping-stopped">
          {stoppedText("Ping", replyCount, "reply", "replies")}
        </div>
      )}
      {tcpFallback && (
        <TcpFallbackNotice data-testid="ping-tcp-fallback">No TTL over TCP.</TcpFallbackNotice>
      )}
      {error && <NetworkToolError error={error} code={errorCode} tool="ping" host={host} />}

      {results.length > 0 && (
        <div className="network-panel__chart-section" data-testid="ping-chart">
          <span className="network-panel__chart-title">
            {chartWindowed ? `Latency graph · last ${PING_CHART_WINDOW} replies` : "Latency graph"}
          </span>
          <LatencyChart
            points={latencyPoints}
            intervalMs={intervalMs === "" ? undefined : intervalMs}
          />
        </div>
      )}

      {statsLines && (
        <div className="network-panel__stats" data-testid="ping-stats">
          <span>{statsLines[0]}</span>
          <span>{statsLines[1]}</span>
        </div>
      )}
      {truncationNote && (
        <div className="network-panel__info" data-testid="ping-truncated">
          {truncationNote}
        </div>
      )}
      {status === "running" && !displayStats && (
        <div className="network-panel__stats" data-testid="ping-stats">
          <span>Waiting for first reply…</span>
        </div>
      )}

      <NetworkToolHistory tool="ping" onRerun={handleRerun} rerunDisabled={status === "running"} />
    </form>
  );
}
