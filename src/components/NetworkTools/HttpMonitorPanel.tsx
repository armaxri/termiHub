import { useState, useCallback, useEffect, useRef } from "react";
import { Play, RefreshCw } from "lucide-react";
import {
  Button,
  Checkbox,
  Tooltip,
  toast,
  Field,
  Input,
  NumberInput,
  Select,
  EmptyState,
  InlineStatus,
} from "@/components/ui";
import { useAutofocusSelect } from "@/hooks/useAutofocusSelect";
import { useAppStore } from "@/store/appStore";
import { useListenerGroup } from "@/hooks/useTauriListener";
import {
  networkHttpMonitorStart,
  networkHttpMonitorStop,
  networkHttpMonitorRemove,
  networkHttpMonitorPause,
  networkHttpMonitorResume,
  networkHttpMonitorList,
  onHttpMonitorCheck,
} from "@/services/networkApi";
import type { HttpMonitorState, HttpCheckResult } from "@/types/network";
import { RunLocationSelect } from "@/components/RunLocationSelect";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { hostChoice } from "@/utils/hostChoice";
import { THIS_COMPUTER, type RunLocation } from "@/utils/runLocation";
import { listHttpMonitorChecks } from "@/services/networkHistoryApi";
import { HttpMonitorChecks } from "./HttpMonitorChecks";
import { HttpMonitorRow } from "./HttpMonitorRow";
import {
  monitorNextSteps,
  monitorRowName,
  monitorRunActions,
  type MonitorNextStep,
} from "./monitorRow";
import { t, tf } from "@/i18n/catalog";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { exportNetworkResults } from "./exportResults";
import { httpMonitorChecksToCsv, mergeChecks } from "./httpMonitorHistory";
import { isValidHttpUrl, validateIntRange } from "@/utils/fieldValidation";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { ITEM_DESCRIPTION_MAX_LENGTH, normalizeItemDescription } from "@/utils/itemDescription";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** How many of the newest checks the chart shows (and loads from history). */
const MAX_HISTORY = 120;

/** HTTP methods offered by the monitor's Method dropdown. */
const HTTP_METHOD_OPTIONS = [
  { value: "GET", label: "GET" },
  { value: "HEAD", label: "HEAD" },
  { value: "POST", label: "POST" },
];

/**
 * HTTP monitor diagnostic tab content.
 *
 * Unlike the Traceroute and Port Scanner panels (which share the
 * `useNetworkTask` hook), the monitor keeps its own listener wiring: monitors
 * are long-lived and the active one's check listener must outlive individual
 * start/stop cycles and a perpetual monitor list, whereas the hook tears its
 * listener down on stop. As with Ping, the listener is registered *before* the
 * start command so the backend's immediate first check is never missed (#1002).
 */
export function HttpMonitorPanel() {
  const [url, setUrl] = useState("https://");
  // UI uses seconds; API takes milliseconds
  const [intervalSecs, setIntervalSecs] = useState<number | "">(30);
  const [method, setMethod] = useState("GET");
  const [expectedStatus, setExpectedStatus] = useState<number | "">(200);
  const [timeoutSecs, setTimeoutSecs] = useState<number | "">(10);
  // SEC-008 opt-in: loopback / private / unique-local targets are refused unless
  // the user allows them for this monitor. Off by default (#4017).
  const [allowPrivateNetwork, setAllowPrivateNetwork] = useState(false);
  // The row name and one-line description the sidebar shows (#5789); blank
  // means the row falls back to the URL / shows no description.
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [monitors, setMonitors] = useState<HttpMonitorState[]>([]);
  const setHttpMonitors = useAppStore((s) => s.setHttpMonitors);
  const [history, setHistory] = useState<HttpCheckResult[]>([]);
  const [activeMonitorId, setActiveMonitorId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Where the next monitor should run — This computer (default) or an agent,
  // which probes the target from its own vantage and streams the checks back
  // (#2592). Session-only form state; the chosen value is recorded per monitor
  // id in the run-location store once the monitor is created.
  // `null` while setting up again a monitor whose machine could not be read:
  // where it runs is the question to answer (F-009 round 2).
  const [runLocation, setRunLocation] = useState<RunLocation | null>(THIS_COMPUTER);
  // The monitor being set up again; "Save and start" replaces it.
  const [repairing, setRepairing] = useState<HttpMonitorState | null>(null);
  const { remoteAgents: agents } = useProjectedAgents();
  const connectAgent = useConnectAgent();
  // The URL says it is wrong once it was left, not before it was typed (F-009).
  const [urlLeft, setUrlLeft] = useState(false);
  // What the last "Save and start" saved, said beside the button (#6341): the
  // form is then a blank new-monitor draft again, never the saved one.
  const [saved, setSaved] = useState<string | null>(null);

  const urlRef = useAutofocusSelect<HTMLInputElement>();

  // The check listener filters by the active monitor id; a ref mirrors the state
  // so the callback (registered before start) always reads the current id without
  // re-subscribing. The listener group tears the listener down on
  // stop/unmount/restart, including one still registering at unmount (#4576).
  const activeMonitorIdRef = useRef<string | null>(null);
  const checkListener = useListenerGroup();
  // Guards against a Start double-fire (#1147, GAP #7). The Button's async
  // lifecycle only disables on the *next* click; two clicks in the same tick
  // both reach handleStart before React re-renders the pending state, spawning
  // two backend monitors for one URL. This synchronous ref rejects the second
  // call immediately, so only one start is ever in flight.
  const startInFlightRef = useRef(false);
  // Buffers check events that arrive *while a start is in flight* but before the
  // monitor id has come back (#2684). The backend runs an immediate first check
  // the moment its poll task runs, which can be emitted before
  // `networkHttpMonitorStart` resolves — so the listener cannot yet match it by
  // id. Rather than drop it (leaving the panel blank until the next check, up to
  // one full interval — 30s by default — away), buffer it here and reconcile the
  // matching ones once the id is known.
  const pendingChecksRef = useRef<HttpCheckResult[]>([]);

  const loadMonitors = useCallback(async () => {
    try {
      const list = await networkHttpMonitorList();
      setMonitors(list);
      // Keep the sidebar's shared slice current too (#5814): a stop, pause or
      // resume from this panel emits no check event the sidebar could react to.
      setHttpMonitors(list);
    } catch (err) {
      frontendLog("http_monitor", `Failed to list monitors: ${errorMessage(err)}`);
      toast.error(`Failed to refresh monitors: ${errorMessage(err)}`);
    }
  }, [setHttpMonitors]);

  useEffect(() => {
    void loadMonitors();
  }, [loadMonitors]);

  const stopListening = useCallback(() => {
    checkListener.release();
    pendingChecksRef.current = [];
  }, [checkListener]);

  /** Append a check result to the rolling history (capped at MAX_HISTORY). */
  const appendCheck = useCallback((result: HttpCheckResult) => {
    setHistory((prev) => mergeChecks(prev, [result], MAX_HISTORY));
  }, []);

  const clearActiveMonitor = useCallback(() => {
    activeMonitorIdRef.current = null;
    setActiveMonitorId(null);
    setHistory([]);
    stopListening();
  }, [stopListening]);

  /**
   * Display an existing monitor's checks (#3462): rehydrate the chart and table
   * from the backend-recorded history, then keep appending its live checks. The
   * listener is attached before the history loads so no check falls in between;
   * the merge drops a check that is in both.
   */
  const showMonitor = useCallback(
    async (id: string) => {
      stopListening();
      activeMonitorIdRef.current = id;
      setActiveMonitorId(id);
      setHistory([]);
      try {
        const held = await checkListener.attach(() =>
          onHttpMonitorCheck((result: HttpCheckResult) => {
            if (result.monitorId === activeMonitorIdRef.current) appendCheck(result);
          })
        );
        // The user may have switched monitors (or the panel unmounted) while the
        // listener registered; the group has then already unlistened it.
        if (!held || activeMonitorIdRef.current !== id) return;
        const stored = await listHttpMonitorChecks(id, MAX_HISTORY);
        if (activeMonitorIdRef.current === id) {
          setHistory((prev) => mergeChecks(stored, prev, MAX_HISTORY));
        }
      } catch (err) {
        frontendLog("http_monitor", `Failed to load check history: ${errorMessage(err)}`);
      }
    },
    [stopListening, appendCheck, checkListener]
  );

  /** Export the displayed monitor's full recorded history as CSV. */
  const handleExport = useCallback(async () => {
    const id = activeMonitorIdRef.current;
    if (!id) return;
    let checks = history;
    try {
      checks = mergeChecks(await listHttpMonitorChecks(id), history, Number.MAX_SAFE_INTEGER);
    } catch (err) {
      frontendLog("http_monitor", `Failed to load full check history: ${errorMessage(err)}`);
    }
    const url = monitors.find((m) => m.config.id === id)?.config.url ?? id;
    await exportNetworkResults(
      `http-monitor-${url.replace(/^https?:\/\//, "")}`,
      httpMonitorChecksToCsv(checks)
    );
  }, [history, monitors]);

  // Inline validation. A real scheme+host URL check replaces the brittle
  // `url === "https://"` sentinel, and the numeric fields are range-checked.
  const urlValid = isValidHttpUrl(url);
  // The bare "https://" it starts with is not yet an answer to complain about.
  const urlTyped = url.trim() !== "" && url.trim() !== "https://";
  const urlError = urlLeft && urlTyped && !urlValid ? "Enter a valid http(s) URL" : null;
  const intervalError = validateIntRange(intervalSecs, { min: 1, max: 86_400, label: "Interval" });
  const timeoutError = validateIntRange(timeoutSecs, { min: 1, max: 3600, label: "Timeout" });
  const statusError = validateIntRange(expectedStatus, {
    min: 100,
    max: 599,
    label: "Expected status",
    allowEmpty: true,
  });
  const canStart =
    urlValid && !intervalError && !timeoutError && !statusError && runLocation !== null;

  /** Make the form a blank new monitor's again (after a save, or leaving "set up again"). */
  const resetDraft = useCallback(() => {
    setRepairing(null);
    setRunLocation(THIS_COMPUTER);
    setUrl("https://");
    setMethod("GET");
    setIntervalSecs(30);
    setExpectedStatus(200);
    setTimeoutSecs(10);
    setAllowPrivateNetwork(false);
    setName("");
    setDescription("");
    setUrlLeft(false);
  }, []);

  const handleStart = useCallback(async () => {
    if (!canStart || runLocation === null) return;
    // Reject a re-entrant start while one is already in flight (#1147, GAP #7).
    if (startInFlightRef.current) return;
    startInFlightRef.current = true;
    setError(null);
    setSaved(null);
    setHistory([]);
    stopListening();
    try {
      // Register the check listener BEFORE starting. The backend runs an
      // immediate first check (run_monitor calls check_once before the first
      // interval sleep) and emits it as soon as the spawned task runs, so a
      // listener attached only after start — as the old activeMonitorId-gated
      // effect did — could miss that first check and leave the panel blank for
      // up to one interval (#1002).
      //
      // Even with the listener attached first, that immediate check can be
      // emitted *before* networkHttpMonitorStart resolves — i.e. before the
      // monitor id is known — so the listener cannot yet match it by id. Buffer
      // such checks and reconcile them once the id is set (#2684); dropping them
      // left the panel blank until the next interval (30s by default) on a fast
      // (e.g. loopback) target.
      const held = await checkListener.attach(() =>
        onHttpMonitorCheck((result: HttpCheckResult) => {
          const activeId = activeMonitorIdRef.current;
          if (activeId !== null) {
            if (result.monitorId === activeId) appendCheck(result);
            return;
          }
          // No active id yet: only buffer while our own start is in flight, so a
          // stray event outside a start is still ignored.
          if (startInFlightRef.current) pendingChecksRef.current.push(result);
        })
      );
      // The panel unmounted (or the listener was torn down) while registering:
      // the group already unlistened it, so abandon this start (#4576).
      if (!held) return;

      const monitorId = await networkHttpMonitorStart(
        url.trim(),
        Number(intervalSecs) * 1000,
        method,
        expectedStatus !== "" ? expectedStatus : undefined,
        Number(timeoutSecs) * 1000,
        runLocation,
        allowPrivateNetwork,
        normalizeItemDescription(name),
        normalizeItemDescription(description)
      );
      activeMonitorIdRef.current = monitorId;
      setActiveMonitorId(monitorId);
      // Reconcile any checks buffered before the id was known (see the listener).
      const buffered = pendingChecksRef.current;
      pendingChecksRef.current = [];
      for (const result of buffered) {
        if (result.monitorId === monitorId) appendCheck(result);
      }
      // Set up again: the new one takes the broken one's place.
      if (repairing) await networkHttpMonitorRemove(repairing.config.id);
      // Saved: the form is a new monitor's draft again; the saved one is
      // edited, started and stopped from its entry (#6341).
      setSaved(normalizeItemDescription(name) ?? url.trim());
      resetDraft();
      await loadMonitors();
    } catch (err) {
      stopListening();
      setError(errorMessage(err));
      frontendLog("http_monitor", `Start failed: ${errorMessage(err)}`);
    } finally {
      startInFlightRef.current = false;
    }
  }, [
    canStart,
    url,
    intervalSecs,
    method,
    expectedStatus,
    timeoutSecs,
    runLocation,
    allowPrivateNetwork,
    name,
    description,
    loadMonitors,
    stopListening,
    appendCheck,
    checkListener,
    repairing,
    resetDraft,
  ]);

  const handleStop = useCallback(async () => {
    if (!activeMonitorIdRef.current) return;
    try {
      // Keep the stopped monitor displayed: its checks stay visible (#3462).
      await networkHttpMonitorStop(activeMonitorIdRef.current);
      await loadMonitors();
    } catch (err) {
      setError(errorMessage(err));
      toast.error(`Failed to stop monitor: ${errorMessage(err)}`);
    }
  }, [loadMonitors]);

  const handleStopMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorStop(id);
        await loadMonitors();
      } catch (err) {
        setError(errorMessage(err));
        toast.error(`Failed to stop monitor: ${errorMessage(err)}`);
      }
    },
    [loadMonitors]
  );

  const handlePauseMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorPause(id);
        await loadMonitors();
      } catch (err) {
        setError(errorMessage(err));
        toast.error(`Failed to pause monitor: ${errorMessage(err)}`);
      }
    },
    [loadMonitors]
  );

  const handleResumeMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorResume(id);
        await loadMonitors();
        // Show the resumed monitor with its past checks rehydrated (#3462).
        if (id !== activeMonitorIdRef.current) await showMonitor(id);
      } catch (err) {
        setError(errorMessage(err));
        toast.error(`Failed to resume monitor: ${errorMessage(err)}`);
      }
    },
    [loadMonitors, showMonitor]
  );

  const handleRemoveMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorRemove(id);
        if (id === activeMonitorIdRef.current) clearActiveMonitor();
        await loadMonitors();
      } catch (err) {
        setError(errorMessage(err));
        toast.error(`Failed to remove monitor: ${errorMessage(err)}`);
      }
    },
    [loadMonitors, clearActiveMonitor]
  );

  /**
   * A reason's next step (F-009): connect the monitor's agent, or set up again
   * one whose machine cannot be read: its settings fill the form, where Run on
   * is chosen, and the old one can then be deleted.
   */
  const handleNextStep = useCallback(
    (step: MonitorNextStep["id"], id: string) => {
      const m = monitors.find((x) => x.config.id === id);
      if (!m) return;
      if (step === "connectAgent") {
        const host = hostChoice(m.config.host);
        if (host.kind === "agent") void connectAgent(host.agentId);
        return;
      }
      setRepairing(m);
      setRunLocation(null);
      setUrl(m.config.url);
      setMethod(m.config.method);
      setIntervalSecs(Math.round(m.config.intervalMs / 1000));
      setExpectedStatus(m.config.expectedStatus ?? "");
      setTimeoutSecs(Math.round(m.config.timeoutMs / 1000));
      setName(m.config.name ?? "");
      setDescription(m.config.description ?? "");
      // After the render that empties Run on: that is the question to answer.
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('[data-testid="http-monitor-run-location"]')?.focus()
      );
    },
    [monitors, connectAgent]
  );

  // Tear the listener down on unmount.
  useEffect(() => stopListening, [stopListening]);

  const activeMonitor = monitors.find((m) => m.config.id === activeMonitorId);
  // The header offers Stop while the displayed monitor runs. A monitor missing
  // from the list was just started (the list refresh is still in flight).
  const activeRunning = activeMonitorId !== null && (activeMonitor?.running ?? true);

  return (
    <form className="network-panel" data-testid="http-monitor-panel">
      <div className="network-panel__header">
        <span className="network-panel__title" data-testid="http-monitor-title">
          {repairing
            ? tf("monitor.repair.title", { name: monitorRowName(repairing).replace(/\/$/, "") })
            : "HTTP monitor"}
        </span>
        <div className="network-panel__actions">
          <Tooltip content="Refresh monitor list" side="bottom">
            <Button
              variant="ghost"
              size="sm"
              icon={<RefreshCw size={ICON_SIZE.sm} />}
              onClick={loadMonitors}
              aria-label="Refresh monitor list"
            />
          </Tooltip>
        </div>
      </div>

      <section
        className="network-panel__editor"
        aria-labelledby="http-monitor-form-title"
        data-testid="http-monitor-editor"
      >
        <div
          className="ui-section-label network-panel__section-title"
          id="http-monitor-form-title"
          data-testid="http-monitor-form-title"
        >
          {t("monitor.form.title")}
        </div>
        <div className="network-panel__form">
          <Field
            className="network-panel__field network-panel__field--wide"
            label="URL"
            htmlFor="http-monitor-url"
            error={urlError ?? undefined}
          >
            <Input
              ref={urlRef}
              id="http-monitor-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onBlur={() => setUrlLeft(true)}
              error={!!urlError}
              placeholder="https://example.com"
              data-testid="http-monitor-url"
            />
          </Field>
          <Field
            className="network-panel__field network-panel__field--small"
            label="Method"
            htmlFor="http-monitor-method"
          >
            <Select
              value={method}
              onChange={setMethod}
              options={HTTP_METHOD_OPTIONS}
              aria-label="HTTP method"
              data-testid="http-monitor-method"
            />
          </Field>
          <Field
            className="network-panel__field network-panel__field--small"
            label="Interval (s)"
            htmlFor="http-monitor-interval"
            error={intervalError ?? undefined}
          >
            <NumberInput
              id="http-monitor-interval"
              min={1}
              value={intervalSecs}
              onValueChange={setIntervalSecs}
              error={!!intervalError}
              data-testid="http-monitor-interval"
            />
          </Field>
          <Field
            className="network-panel__field network-panel__field--small"
            label="Expected status"
            htmlFor="http-monitor-expected-status"
            error={statusError ?? undefined}
          >
            <NumberInput
              id="http-monitor-expected-status"
              value={expectedStatus}
              onValueChange={setExpectedStatus}
              error={!!statusError}
              placeholder="200"
              data-testid="http-monitor-expected-status"
            />
          </Field>
          <Field
            className="network-panel__field network-panel__field--small"
            label="Timeout (s)"
            htmlFor="http-monitor-timeout"
            error={timeoutError ?? undefined}
          >
            <NumberInput
              id="http-monitor-timeout"
              min={1}
              value={timeoutSecs}
              onValueChange={setTimeoutSecs}
              error={!!timeoutError}
              data-testid="http-monitor-timeout"
            />
          </Field>
          <Field
            className="network-panel__field network-panel__field--small"
            label="Run on"
            htmlFor="http-monitor-run-location"
            error={runLocation === null ? t("monitor.repair.chooseWhere") : undefined}
          >
            <RunLocationSelect
              value={runLocation}
              agents={agents}
              onChange={setRunLocation}
              // Short: the field is narrow; its error line says the whole.
              placeholder={t("monitor.repair.choose")}
              aria-label="Run HTTP monitor on"
              data-testid="http-monitor-run-location"
            />
          </Field>
          <Field
            className="network-panel__field network-panel__field--small"
            label="Private network"
            htmlFor="http-monitor-allow-private"
            hint="Allow localhost / LAN"
          >
            <Checkbox
              id="http-monitor-allow-private"
              checked={allowPrivateNetwork}
              onCheckedChange={setAllowPrivateNetwork}
              data-testid="http-monitor-allow-private"
            />
          </Field>
          <Field
            className="network-panel__field network-panel__field--text"
            label="Name (optional)"
            htmlFor="http-monitor-name"
            hint="Shown in the sidebar instead of the URL."
          >
            <Input
              id="http-monitor-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Shop front page"
              data-testid="http-monitor-name"
            />
          </Field>
          <Field
            className="network-panel__field network-panel__field--text"
            label="Description (optional)"
            htmlFor="http-monitor-description"
            hint="One short line shown under the name in the sidebar."
          >
            <Input
              id="http-monitor-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={ITEM_DESCRIPTION_MAX_LENGTH}
              placeholder="What this monitor watches"
              data-testid="http-monitor-description"
            />
          </Field>
        </div>
        <div className="network-panel__editor-actions">
          {repairing ? (
            <span className="network-panel__editor-note" data-testid="http-monitor-replaces">
              {tf("monitor.form.replaces", {
                name: monitorRowName(repairing).replace(/\/$/, ""),
              })}
            </span>
          ) : (
            <InlineStatus
              kind="success"
              message={saved ? tf("monitor.form.saved", { name: saved }) : null}
              detail={saved ? t("monitor.form.savedDetail") : undefined}
              testId="http-monitor-saved"
            />
          )}
          {repairing && (
            <Button
              variant="secondary"
              size="sm"
              onClick={resetDraft}
              data-testid="http-monitor-repair-cancel"
            >
              Cancel
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            icon={<Play size={ICON_SIZE.sm} />}
            pendingLabel="Starting…"
            errorToast={false}
            type="submit"
            disabled={!canStart}
            onClick={handleStart}
            data-testid="http-monitor-start"
          >
            {t("monitor.form.saveAndStart")}
          </Button>
        </div>
      </section>

      {error && <div className="network-panel__error">{error}</div>}

      {/* Displayed monitor's checks — persisted history plus live (#3462) */}
      {activeMonitorId && (
        <HttpMonitorChecks
          history={history}
          intervalMs={activeMonitor?.config.intervalMs}
          onExport={handleExport}
          title={activeMonitor ? monitorRowName(activeMonitor).replace(/\/$/, "") : (saved ?? "")}
          onStop={activeRunning ? handleStop : undefined}
        />
      )}

      {/* All monitors (running, paused, and stopped-but-listed) */}
      {monitors.length > 0 && (
        <>
          <div className="ui-section-label network-panel__section-title">Monitors</div>
          {monitors.map((m) => {
            // Where it runs is stored with it (#6039).
            const location = hostChoice(m.config.host);
            const agent =
              location.kind === "agent" ? agents.find((a) => a.id === location.agentId) : undefined;
            return (
              <HttpMonitorRow
                key={m.config.id}
                monitor={m}
                runs={monitorRunActions(m, location)}
                nextSteps={monitorNextSteps(m, location, agent?.connectionState === "connected")}
                onNextStep={handleNextStep}
                whereUnknown={location.kind === "unreadable"}
                runsOn={
                  // An unreadable one says so in its reason line.
                  location.kind === "agent" ? (agent?.name ?? location.agentId) : undefined
                }
                onShow={(id) => void showMonitor(id)}
                onPause={handlePauseMonitor}
                onResume={handleResumeMonitor}
                onStop={handleStopMonitor}
                onRemove={handleRemoveMonitor}
              />
            );
          })}
        </>
      )}

      {monitors.length === 0 && !activeMonitorId && (
        <EmptyState
          variant="panel"
          title="No monitors yet. Enter a URL above and click “Save and start”."
          data-testid="http-monitor-empty"
        />
      )}
    </form>
  );
}
