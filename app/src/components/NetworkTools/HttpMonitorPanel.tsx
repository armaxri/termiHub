import { useState, useCallback, useEffect, useId, useMemo, useRef } from "react";
import { toast, InlineStatus } from "@/components/ui";
import { ServiceEditorShell } from "@/components/ServiceEditor/ServiceEditorShell";
import { parseBackendError } from "@/utils/backendErrorCode";
import { useAutofocusSelect } from "@/hooks/useAutofocusSelect";
import { useAppStore } from "@/store/appStore";
import { markRowSaved } from "@/store/savedRows";
import { useListenerGroup } from "@/hooks/useTauriListener";
import {
  networkHttpMonitorStart,
  networkHttpMonitorStop,
  networkHttpMonitorPause,
  networkHttpMonitorResume,
  networkHttpMonitorList,
  networkHttpMonitorUpdate,
  onHttpMonitorCheck,
} from "@/services/networkApi";
import type { HttpMonitorState, HttpCheckResult } from "@/types/network";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { hostChoice } from "@/utils/hostChoice";
import { listHttpMonitorChecks } from "@/services/networkHistoryApi";
import { HttpMonitorChecks } from "./HttpMonitorChecks";
import {
  HttpMonitorFailure,
  type HttpMonitorAction,
  type HttpMonitorFailureState,
} from "./HttpMonitorFailure";
import { HttpMonitorOpenActions } from "./HttpMonitorOpenActions";
import { HttpMonitorOpenReason } from "./HttpMonitorOpenReason";
import { HttpMonitorOpenState } from "./HttpMonitorOpenState";
import { useMonitorNow } from "./useSidebarMonitors";
import {
  HttpMonitorEditor,
  HttpMonitorEditorActions,
  HttpMonitorEditorNote,
  httpMonitorEditorTitle,
  savedStatusKind,
  monitorTitle,
  type HttpMonitorEditorMode,
  type SavedStatus,
} from "./HttpMonitorEditor";
import {
  NEW_DRAFT,
  draftArgs,
  draftErrors,
  draftFromMonitor,
  type HttpMonitorDraft,
} from "./httpMonitorDraft";
import { useMonitorEditRequest, type MonitorEditKind } from "./monitorEditRequest";
import { takeNewMonitorFolder, useMonitorShowRequest } from "./monitorShowRequest";
import { placeInFolder } from "./monitorFolders";
import { useMonitorDelete, useShownMonitors } from "./monitorDelete";
import { savedStatusNow } from "./httpMonitorSaved";
import {
  monitorNextSteps,
  monitorOfflineAgent,
  monitorRunActions,
  monitorStartHeldBack,
  type MonitorNextStep,
} from "./monitorRow";
import { tf } from "@/i18n/catalog";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { exportNetworkResults } from "./exportResults";
import { httpMonitorChecksToCsv, mergeChecks } from "./httpMonitorHistory";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { normalizeItemDescription } from "@/utils/itemDescription";
import { useMonitorTabTitle } from "./useMonitorTabTitle";
import { NETWORK_TOOL_TAB_LABEL } from "@/utils/networkToolTabTitle";

/** How many of the newest checks the chart shows (and loads from history). */
const MAX_HISTORY = 120;

/** Actions the form runs: their failure shows above the form's actions (#8434). */
const FORM_ACTIONS: ReadonlySet<HttpMonitorAction> = new Set(["create", "save", "start"]);

/** Keep a form action's failure, drop an open monitor's (it no longer applies). */
function keepFormFailure(f: HttpMonitorFailureState | null): HttpMonitorFailureState | null {
  return f && FORM_ACTIONS.has(f.action) ? f : null;
}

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
  // The form's values and what it does: a new monitor (#6341), a saved one
  // edited in place (#6343), or one set up again.
  const [draft, setDraft] = useState<HttpMonitorDraft>(NEW_DRAFT);
  const [mode, setMode] = useState<HttpMonitorEditorMode>({ kind: "new" });
  // Bumped to give the form a fresh start (its "URL was left" state).
  const [editorKey, setEditorKey] = useState(0);
  const [monitors, setMonitors] = useState<HttpMonitorState[]>([]);
  // A deleted monitor leaves the list at once; Undo brings it back (#6831).
  const shownMonitors = useShownMonitors(monitors);
  const setHttpMonitors = useAppStore((s) => s.setHttpMonitors);
  // The live list the sidebar keeps current on every check (#9093): the open
  // monitor's state on the header reads it, so it moves as its row does.
  const liveMonitors = useAppStore((s) => s.httpMonitors);
  const now = useMonitorNow();
  const [history, setHistory] = useState<HttpCheckResult[]>([]);
  const [activeMonitorId, setActiveMonitorId] = useState<string | null>(null);
  // The last failed action (#8434): its own heading, the raw text and a Retry.
  const [failure, setFailure] = useState<HttpMonitorFailureState | null>(null);
  const { remoteAgents: agents } = useProjectedAgents();
  const connectAgent = useConnectAgent();
  // What the last save did (#6341), said beside New monitor: a save of a new or
  // an edited monitor folds the form with the saved one in view (#7955, #7999).
  const [saved, setSaved] = useState<SavedStatus | null>(null);
  // Whether the form shows (#6830). A monitor opened from the sidebar shows its
  // checks at the top, with the New monitor form folded behind a button.
  const [formOpen, setFormOpen] = useState(() => !useMonitorShowRequest.getState().showId);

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

  /** Record a failed `action`, with `retry` running it again (#8434). */
  const fail = useCallback(
    (action: HttpMonitorAction, err: unknown, retry: () => Promise<void>) => {
      const { code, message } = parseBackendError(err);
      setFailure({ action, message, code, retry });
      frontendLog("http_monitor", `${action} failed: ${message}`);
    },
    []
  );

  const loadMonitors = useCallback(async () => {
    try {
      const list = await networkHttpMonitorList();
      setMonitors(list);
      // Keep the sidebar's shared slice current too (#5814): a stop, pause or
      // resume from this panel emits no check event the sidebar could react to.
      setHttpMonitors(list);
    } catch (err) {
      frontendLog("http_monitor", `Failed to list monitors: ${errorMessage(err)}`);
      toast.failure({
        title: "Couldn't refresh monitors",
        reason: err,
        retry: () => void loadMonitors(),
      });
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
    setFailure(keepFormFailure);
    activeMonitorIdRef.current = null;
    setActiveMonitorId(null);
    setHistory([]);
    setFormOpen(true);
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
      // Another monitor's stop/pause/resume failure no longer applies.
      setFailure(keepFormFailure);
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

  const canSave = draftErrors(draft, false).valid;
  // The edited monitor as it is now (it may have started or stopped since).
  const shownMode = useMemo<HttpMonitorEditorMode>(
    () =>
      mode.kind === "new"
        ? mode
        : {
            kind: mode.kind,
            monitor: monitors.find((m) => m.config.id === mode.monitor.config.id) ?? mode.monitor,
          },
    [mode, monitors]
  );
  /** Make the form a blank new monitor's again (after a save, or leaving "set up again"). */
  const resetDraft = useCallback(() => {
    setFailure(null);
    setMode({ kind: "new" });
    setDraft(NEW_DRAFT);
    setEditorKey((key) => key + 1);
  }, []);

  /** Fill the form with a saved monitor's settings, in `kind` mode. */
  const loadIntoForm = useCallback((kind: "edit" | "repair", monitor: HttpMonitorState) => {
    setSaved(null);
    setFailure(null);
    setFormOpen(true);
    setMode({ kind, monitor });
    setDraft({ ...draftFromMonitor(monitor), ...(kind === "repair" && { runLocation: null }) });
    setEditorKey((key) => key + 1);
    // After the render: Run on is the question when setting up again.
    const field = kind === "repair" ? "http-monitor-run-location" : "http-monitor-url";
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-testid="${field}"]`)?.focus()
    );
  }, []);

  /**
   * After a save, new or edited (#7955, #7999): say what it did beside New
   * monitor, fold the form behind it (its Save and start would make another
   * one) and show the saved monitor's checks.
   */
  const finishSave = useCallback(
    async (status: SavedStatus) => {
      setSaved(status);
      // Its row in the sidebar shows the shared just-saved mark (#8029).
      markRowSaved("monitors", status.monitorId);
      resetDraft();
      setFormOpen(false);
      await loadMonitors();
      if (activeMonitorIdRef.current !== status.monitorId) await showMonitor(status.monitorId);
    },
    [resetDraft, loadMonitors, showMonitor]
  );

  const handleStart = useCallback(async () => {
    if (!canSave || draft.runLocation === null) return;
    // Reject a re-entrant start while one is already in flight (#1147, GAP #7).
    if (startInFlightRef.current) return;
    startInFlightRef.current = true;
    setFailure(null);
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

      const created = await networkHttpMonitorStart(...draftArgs(draft, draft.runLocation));
      const { monitorId } = created;
      // Made from a folder's "New monitor": it goes into that folder (#9935).
      await placeInFolder(monitorId, takeNewMonitorFolder());
      activeMonitorIdRef.current = monitorId;
      setActiveMonitorId(monitorId);
      // Reconcile any checks buffered before the id was known (see the listener).
      const buffered = pendingChecksRef.current;
      pendingChecksRef.current = [];
      for (const result of buffered) {
        if (result.monitorId === monitorId) appendCheck(result);
      }
      // Saved: the same view as after an edit, the new monitor open (#7999).
      // One its agent refused is saved too (#10199): it opens with the
      // refusal on it, and its Start runs it again instead of a second create.
      const name = normalizeItemDescription(draft.name) ?? draft.url.trim();
      await finishSave({
        name,
        monitorId,
        ran: created.started,
        ...(!created.started && { notStarted: true }),
        message: tf(created.started ? "monitor.form.saved" : "monitor.form.savedNotStarted", {
          name,
        }),
      });
    } catch (err) {
      stopListening();
      fail("create", err, () => retryRef.current.start());
    } finally {
      startInFlightRef.current = false;
    }
  }, [canSave, draft, stopListening, appendCheck, checkListener, finishSave, fail]);

  /**
   * Save the edited monitor in place (#6343): its id and checks stay. A running
   * one restarts with the new settings; `run` also starts a stopped one. One
   * set up again is saved the same way, so it keeps its checks too (#6347).
   */
  const handleSaveEdit = useCallback(
    async (run: boolean) => {
      if (shownMode.kind === "new" || !canSave || draft.runLocation === null) return;
      const { id } = shownMode.monitor.config;
      const wasRunning = shownMode.monitor.running;
      setFailure(null);
      setSaved(null);
      // Which step failed names the failure: saving the settings, or starting.
      let step: HttpMonitorAction = "save";
      try {
        await networkHttpMonitorUpdate(id, ...draftArgs(draft, draft.runLocation));
        step = "start";
        if (run && !wasRunning) await networkHttpMonitorResume(id);
        const name = normalizeItemDescription(draft.name) ?? draft.url.trim();
        const key = wasRunning
          ? "monitor.form.savedRestarted"
          : run
            ? "monitor.form.savedStarted"
            : "monitor.form.savedChanges";
        await finishSave({
          name,
          monitorId: id,
          ran: run || wasRunning,
          message: tf(key, { name }),
        });
      } catch (err) {
        fail(step, err, () => retryRef.current.saveEdit(run));
      }
    },
    [shownMode, canSave, draft, finishSave, fail]
  );

  const handleEdit = useCallback(
    (id: string, kind: MonitorEditKind = "edit") => {
      const monitor = monitors.find((m) => m.config.id === id);
      if (monitor) loadIntoForm(kind, monitor);
    },
    [monitors, loadIntoForm]
  );

  // "Edit" (or "Set it up again") on a sidebar row opens this page with that
  // monitor in the form.
  const editRequest = useMonitorEditRequest((s) => s.editId);
  const editKind = useMonitorEditRequest((s) => s.kind);
  useEffect(() => {
    if (!editRequest || !monitors.some((m) => m.config.id === editRequest)) return;
    handleEdit(editRequest, editKind);
    useMonitorEditRequest.getState().clear();
  }, [editRequest, editKind, monitors, handleEdit]);

  /** Unfold the New monitor form and put the cursor in its URL. */
  const openForm = useCallback(() => {
    setFormOpen(true);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-testid="http-monitor-url"]')?.focus()
    );
  }, []);

  // "Open" on a monitor (sidebar row, its menu, a down alert) shows its checks
  // at the top (#6830); a form being edited stays open.
  const showRequest = useMonitorShowRequest((s) => s.showId);
  const editing = mode.kind !== "new";
  useEffect(() => {
    if (!showRequest || !monitors.some((m) => m.config.id === showRequest)) return;
    useMonitorShowRequest.getState().clear();
    if (!editing) setFormOpen(false);
    void showMonitor(showRequest);
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>('[data-testid="http-monitor-displayed-title"]')
        ?.scrollIntoView?.({ block: "nearest" })
    );
  }, [showRequest, monitors, editing, showMonitor]);

  // "New monitor" from the sidebar opens the form.
  const newRequest = useMonitorShowRequest((s) => s.newForm);
  useEffect(() => {
    if (!newRequest) return;
    useMonitorShowRequest.getState().clear();
    openForm();
  }, [newRequest, openForm]);

  // A failure under the open monitor's header says so, with Retry (#8434):
  // no toast on top of it.
  const handleStop = useCallback(async () => {
    if (!activeMonitorIdRef.current) return;
    setFailure(null);
    try {
      // Keep the stopped monitor displayed: its checks stay visible (#3462).
      await networkHttpMonitorStop(activeMonitorIdRef.current);
      await loadMonitors();
    } catch (err) {
      fail("stop", err, () => retryRef.current.stop());
    }
  }, [loadMonitors, fail]);

  const handlePauseMonitor = useCallback(
    async (id: string) => {
      setFailure(null);
      try {
        await networkHttpMonitorPause(id);
        await loadMonitors();
      } catch (err) {
        fail("pause", err, () => retryRef.current.pause(id));
      }
    },
    [loadMonitors, fail]
  );

  const handleResumeMonitor = useCallback(
    async (id: string) => {
      setFailure(null);
      try {
        await networkHttpMonitorResume(id);
        await loadMonitors();
        // Show the resumed monitor with its past checks rehydrated (#3462).
        if (id !== activeMonitorIdRef.current) await showMonitor(id);
      } catch (err) {
        fail("resume", err, () => retryRef.current.resume(id));
      }
    },
    [loadMonitors, showMonitor, fail]
  );

  // Retry runs the newest handler, so it sends the form as it is now.
  const retryRef = useRef({
    start: handleStart,
    saveEdit: handleSaveEdit,
    stop: handleStop,
    pause: handlePauseMonitor,
    resume: handleResumeMonitor,
  });
  useEffect(() => {
    retryRef.current = {
      start: handleStart,
      saveEdit: handleSaveEdit,
      stop: handleStop,
      pause: handlePauseMonitor,
      resume: handleResumeMonitor,
    };
  });

  /** Confirm, then delete with Undo (#6831, #7909): the same flow as the sidebar's. */
  const monitorDelete = useMonitorDelete((monitor) => {
    const id = monitor.config.id;
    if (id === activeMonitorIdRef.current) clearActiveMonitor();
    // The form no longer edits a monitor that is gone.
    if (mode.kind !== "new" && mode.monitor.config.id === id) resetDraft();
  });
  const requestMonitorDelete = monitorDelete.request;
  const handleRemoveMonitor = useCallback(
    (id: string) => {
      const monitor = monitors.find((m) => m.config.id === id);
      if (monitor) requestMonitorDelete(monitor);
    },
    [monitors, requestMonitorDelete]
  );

  /**
   * A reason's next step: connect the monitor's agent, or set up again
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
      loadIntoForm("repair", m);
    },
    [monitors, connectAgent, loadIntoForm]
  );

  // Tear the listener down on unmount.
  useEffect(() => stopListening, [stopListening]);

  const listedActive = shownMonitors.find((m) => m.config.id === activeMonitorId);
  const activeMonitor =
    listedActive && (liveMonitors.find((m) => m.config.id === activeMonitorId) ?? listedActive);
  const activeHost = activeMonitor ? hostChoice(activeMonitor.config.host) : undefined;
  // What the open monitor's header offers (#7955). A monitor missing from the
  // list was just started (the list refresh is still in flight): Stop only.
  const activeRuns =
    activeMonitor && activeHost
      ? monitorRunActions(activeMonitor, activeHost)
      : { pause: false, resume: false, stop: activeMonitorId !== null };
  const activeAgent =
    activeHost?.kind === "agent" ? agents.find((a) => a.id === activeHost.agentId) : undefined;
  // Its agent, by name, while that is not connected (#10222): one it did not
  // start reads Offline, offers Connect agent and holds its Start back.
  const offlineAgent = activeMonitor ? monitorOfflineAgent(activeMonitor, agents) : undefined;
  const startHeldBack = !!activeMonitor && monitorStartHeldBack(activeMonitor, offlineAgent);
  const reasonId = useId();
  const activeSteps =
    activeMonitor && activeHost
      ? monitorNextSteps(
          activeMonitor,
          activeHost,
          activeAgent?.connectionState === "connected",
          offlineAgent
        )
      : [];
  const folded = !(formOpen || (!activeMonitorId && !showRequest));
  // A form action's failure shows in the footer's status row, beside the
  // button that ran it (#9934); a stop, pause or resume failure under the
  // open monitor's header, where it was pressed.
  const failureNotice = failure && <HttpMonitorFailure failure={failure} />;
  const formFailure = failure && FORM_ACTIONS.has(failure.action) ? failureNotice : null;
  const monitorFailure = failure && !FORM_ACTIONS.has(failure.action) ? failureNotice : null;
  const savedNow = savedStatusNow(saved, monitors);
  // Not started because its agent is offline: said in the reason's tone.
  const savedKind = savedStatusKind(
    savedNow,
    startHeldBack && savedNow?.monitorId === activeMonitorId
  );
  // The page is headed like a service editor (#9934): what the form does, or
  // the open monitor's name, with its state in the subtitle when the heading
  // names it.
  const formMonitorId = shownMode.kind === "new" ? null : shownMode.monitor.config.id;
  const headsOpen = activeMonitorId !== null && (folded || formMonitorId === activeMonitorId);
  const openName = activeMonitor ? monitorTitle(activeMonitor) : (saved?.name ?? "");
  const pageTitle = !folded
    ? httpMonitorEditorTitle(shownMode)
    : openName || NETWORK_TOOL_TAB_LABEL["http-monitor"];
  const openState = activeMonitor && activeHost && (
    <HttpMonitorOpenState
      monitor={activeMonitor}
      now={now}
      host={activeHost}
      agentConnected={activeAgent?.connectionState === "connected"}
      offlineAgent={offlineAgent}
    />
  );
  // The tab names the monitor the page shows, as a service editor's tab does.
  useMonitorTabTitle(folded || shownMode.kind !== "new" ? pageTitle : null);

  return (
    <>
      <form className="http-monitor-page" data-testid="http-monitor-panel">
        <ServiceEditorShell
          testId="http-monitor-page"
          isVisible
          title={pageTitle}
          subtitle={
            <>
              {NETWORK_TOOL_TAB_LABEL["http-monitor"]}
              {headsOpen && openState && (
                <>
                  {" · "}
                  {openState}
                </>
              )}
            </>
          }
          note={
            // An empty note draws no status row.
            !folded && (formFailure || shownMode.kind === "repair" || savedNow) ? (
              <HttpMonitorEditorNote
                mode={shownMode}
                saved={savedNow}
                savedKind={savedKind}
                failure={formFailure}
              />
            ) : undefined
          }
          actions={
            folded ? undefined : (
              <HttpMonitorEditorActions
                mode={shownMode}
                draft={draft}
                onSaveAndRun={shownMode.kind === "new" ? handleStart : () => handleSaveEdit(true)}
                onSave={() => handleSaveEdit(false)}
                onCancel={
                  shownMode.kind !== "new"
                    ? resetDraft
                    : activeMonitorId
                      ? () => setFormOpen(false)
                      : undefined
                }
              />
            )
          }
        >
          {!folded ? (
            <HttpMonitorEditor
              key={editorKey}
              mode={shownMode}
              draft={draft}
              onChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
              agents={agents}
              urlRef={urlRef}
            />
          ) : (
            // What the last save did, the form being folded (#7955).
            <InlineStatus
              kind={savedKind}
              message={savedNow?.message ?? null}
              testId="http-monitor-saved"
            />
          )}

          {/* Displayed monitor's checks — persisted history plus live (#3462) */}
          {activeMonitorId && (
            <HttpMonitorChecks
              history={history}
              intervalMs={activeMonitor?.config.intervalMs}
              onExport={handleExport}
              title={openName}
              pageNamesIt={headsOpen}
              state={headsOpen ? undefined : openState}
              actions={
                <HttpMonitorOpenActions
                  monitor={activeMonitor}
                  runs={activeRuns}
                  // Held back while its agent is offline (#10222): the reason says why.
                  startHeldBackBy={startHeldBack ? reasonId : undefined}
                  // It is in the form already: Edit would reset the draft (#9093).
                  inForm={formMonitorId === activeMonitorId && mode.kind !== "new"}
                  onEdit={() => handleEdit(activeMonitorId)}
                  onPause={() => handlePauseMonitor(activeMonitorId)}
                  onResume={() => handleResumeMonitor(activeMonitorId)}
                  onStop={handleStop}
                  onDelete={() => handleRemoveMonitor(activeMonitorId)}
                />
              }
              reason={
                <>
                  {monitorFailure}
                  {activeMonitor && (
                    <HttpMonitorOpenReason
                      id={reasonId}
                      monitor={activeMonitor}
                      offlineAgent={offlineAgent}
                      nextSteps={activeSteps}
                      onNextStep={(step) => handleNextStep(step, activeMonitorId)}
                    />
                  )}
                </>
              }
            />
          )}

          {/* The sidebar is the one list of monitors (#7955), and its shared
              empty state the one first-use state (#9094). */}
        </ServiceEditorShell>
      </form>
      {monitorDelete.dialog}
    </>
  );
}
