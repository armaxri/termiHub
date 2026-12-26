import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Skull } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Modal } from "@/components/ui/Modal";
import { EmptyState } from "@/components/ui/EmptyState";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Select, SelectItem } from "@/components/ui/Select";
import { Tooltip } from "@/components/ui/Tooltip";
import { SearchInput } from "@/components/ui/SearchInput";
import { noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";
import { toast } from "@/components/ui/Toast";
import { listProcesses, killProcess } from "@/services/api";
import type { KillSignal, ProcessInfo, ProcessListing } from "@/types/monitoring";
import { t, tf } from "@/i18n/catalog";
import { frontendLog } from "@/utils/frontendLog";
import { parseBackendError } from "@/utils/backendErrorCode";
import {
  agentChangesUnavailableReason,
  refuseAgentChangeWhileReconnecting,
  useSessionAgentReconnecting,
} from "@/utils/agentReconnectingGate";
import { getPlatform } from "@/utils/platform";
import {
  DEFAULT_KILL_SIGNAL,
  KILL_SIGNALS,
  isDestructiveSignal,
  isSignalAvailable,
  isTerminateOnlyHost,
  signalName,
  signalOptionLabel,
} from "./killSignals";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./StatusBar.css";
import "./ProcessTablePanel.css";
import { clock } from "@/utils/clock";
import { StatusBarTip } from "./StatusBarTip";
import {
  CPU_SCALE_TIP,
  cpuColumnNote,
  HOST_SORT,
  processListCaption,
  processMatchesFilter,
  type SortKey,
} from "./processListQuery";

/** Props for {@link ProcessTablePanel}. */
export interface ProcessTablePanelProps {
  /** Whether the panel is open (controlled). */
  open: boolean;
  /** Called with the next open state (Radix fires `false` on ESC / close / scrim click). */
  onOpenChange: (open: boolean) => void;
  /** Host label shown in the panel title, or `null` when unknown. */
  host: string | null;
  /** Terminal session id whose host's processes are listed / killed. */
  sessionId: string;
  /**
   * Connection type of the monitored session (e.g. `"local"`, `"ssh"`), or
   * `null` when unknown. A local session on a Windows desktop can only
   * terminate processes, so the signal menu is limited there (#3209).
   */
  connectionType?: string | null;
}

/** Auto-refresh cadence while the table is visible (ms) — a separate, on-demand
 * loop from the 2s stats sampling, torn down when the panel closes. */
const PROCESS_REFRESH_INTERVAL_MS = 5000;

/** How long typing in the filter waits before asking the host again (ms). */
const FILTER_DEBOUNCE_MS = 250;

/**
 * Backend code for a session on a remote agent too old to manage its
 * processes (#3210) — the fix is updating the agent, not retrying.
 */
const AGENT_OUTDATED_CODE = "process_agent_outdated";

/**
 * The process table: the top processes on the active session's host, ranked
 * by the sorted column (CPU or memory) on the host itself, with a name / user /
 * pid filter and a mandatory-confirm kill action. A visible line states the
 * cap ("Top 50 processes by memory", #9208).
 *
 * The row order holds while the pointer is over the rows or focus is in them:
 * a refresh updates the values in place and the list re-sorts on leave, so the
 * row the user is about to act on never moves away.
 *
 * Reads on open and auto-refreshes every {@link PROCESS_REFRESH_INTERVAL_MS}
 * **only while open** — the interval is torn down when the panel closes, so it
 * never competes with the always-on 2s stats sampling. A signal is never sent by
 * a refresh: it requires an explicit {@link ConfirmDialog} confirmation that
 * shows the exact pid + process name and the chosen signal. The row's kill
 * button preselects SIGTERM; the dialog's signal menu offers the full common
 * set (#3209), with an explicit warning for the destructive SIGKILL / SIGSTOP
 * and only terminate/kill for a local session on Windows.
 *
 * Composed from the shared {@link Modal}, {@link Button}, {@link ConfirmDialog},
 * {@link Select}, and {@link Tooltip} primitives.
 */
export function ProcessTablePanel({
  open,
  onOpenChange,
  host,
  sessionId,
  connectionType = null,
}: ProcessTablePanelProps) {
  const [listing, setListing] = useState<ProcessListing | null>(null);
  const processes = useMemo(() => listing?.processes ?? [], [listing]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The session's agent must be updated before its processes can be listed
  // (#3210). Terminal for this panel: no retry, no background refresh.
  const [agentOutdated, setAgentOutdated] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>("cpu");
  const [sortDesc, setSortDesc] = useState(true);
  // The filter as typed, and the value last sent to the host (debounced).
  const [filter, setFilter] = useState("");
  const [hostFilter, setHostFilter] = useState("");
  // Hold the row order while the pointer is over the rows or focus is in them.
  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [heldOrder, setHeldOrder] = useState<number[] | null>(null);
  // Drops a reply that a newer request (another sort key / filter) overtook.
  const requestSeq = useRef(0);
  const hostSort = HOST_SORT[sortKey];
  // The process pending kill confirmation (`null` when no confirm is open). The
  // kill never fires until the ConfirmDialog is explicitly confirmed.
  const [killTarget, setKillTarget] = useState<ProcessInfo | null>(null);
  const [killSignal, setKillSignal] = useState<KillSignal>(DEFAULT_KILL_SIGNAL);
  const terminateOnly = isTerminateOnlyHost(connectionType, getPlatform());
  // The session's agent is reconnecting (#7346): it refuses a kill, so the
  // buttons are disabled and say why, as on the agent's other surfaces.
  const killBlocked = useSessionAgentReconnecting(sessionId);

  const refresh = useCallback(
    async (initial: boolean) => {
      if (initial) setLoading(true);
      const seq = ++requestSeq.current;
      try {
        const trimmed = hostFilter.trim();
        const next = await listProcesses(sessionId, {
          sortBy: hostSort,
          ...(trimmed ? { filter: trimmed } : {}),
        });
        if (seq !== requestSeq.current) return;
        setListing(next);
        setError(null);
        setAgentOutdated(false);
      } catch (e) {
        if (seq !== requestSeq.current) return;
        const { code, message } = parseBackendError(e);
        frontendLog("process_table", `list_processes failed: ${message}`);
        if (code === AGENT_OUTDATED_CODE) {
          setAgentOutdated(true);
          return;
        }
        setError(message);
        // Surface the failure on the first (user-triggered) load; a background
        // refresh failure updates the inline error without a toast spam.
        if (initial) toast.failure({ title: `Couldn't list processes`, reason: message });
      } finally {
        if (initial) setLoading(false);
      }
    },
    [sessionId, hostSort, hostFilter]
  );

  // Fetch on open + auto-refresh only while open; tear the interval down on
  // close/unmount so it never runs in the background.
  // A new sort key or filter re-asks the host at once (refresh changes). Only
  // the first load after opening is "initial": a re-ask keeps the table and
  // the filter box on screen.
  const loadedSinceOpen = useRef(false);
  useEffect(() => {
    if (!open) {
      loadedSinceOpen.current = false;
      return;
    }
    const initial = !loadedSinceOpen.current;
    loadedSinceOpen.current = true;
    void refresh(initial);
  }, [open, refresh]);
  useEffect(() => {
    const id = clock.setTimeout(() => setHostFilter(filter), FILTER_DEBOUNCE_MS);
    return () => clock.clearTimeout(id);
  }, [filter]);
  useEffect(() => {
    if (!open || agentOutdated) return;
    const id = clock.setInterval(() => void refresh(false), PROCESS_REFRESH_INTERVAL_MS);
    return () => clock.clearInterval(id);
  }, [open, agentOutdated, refresh]);

  const trimmedFilter = filter.trim();
  const cpuNote = listing ? cpuColumnNote(listing) : null;
  const filterActive = trimmedFilter !== "" || hostFilter.trim() !== "";
  const sorted = useMemo(() => {
    const value = (p: ProcessInfo) => (sortKey === "cpu" ? p.cpuPercent : p.memoryPercent);
    // Narrow at once on screen; the host's filtered answer follows.
    const visible = trimmedFilter
      ? processes.filter((p) => processMatchesFilter(p, trimmedFilter))
      : processes;
    const rows = [...visible].sort((a, b) => value(b) - value(a));
    if (!sortDesc) rows.reverse();
    return rows;
  }, [processes, sortKey, sortDesc, trimmedFilter]);

  // Hold the order while pointed at or focused: capture it once, then keep it
  // until the pointer and focus leave. A user's own sort or filter change
  // clears the capture (see onSort / onFilter) so it applies at once.
  const holdOrder = hovered || focusWithin;
  useEffect(() => {
    if (!holdOrder) setHeldOrder(null);
    else if (heldOrder === null) setHeldOrder(sorted.map((p) => p.pid));
  }, [holdOrder, heldOrder, sorted]);

  const rows = useMemo(() => {
    if (!holdOrder || heldOrder === null) return sorted;
    const rank = new Map(heldOrder.map((pid, i) => [pid, i]));
    // Rows keep their held place with fresh values; a process that appeared
    // since goes to the end, one that exited drops out.
    return [...sorted].sort(
      (a, b) => (rank.get(a.pid) ?? Infinity) - (rank.get(b.pid) ?? Infinity)
    );
  }, [sorted, holdOrder, heldOrder]);

  const onSort = (key: SortKey) => {
    setHeldOrder(null);
    if (key === sortKey) {
      setSortDesc((d) => !d);
    } else {
      setSortKey(key);
      setSortDesc(true);
    }
  };

  const onFilter = (value: string) => {
    setHeldOrder(null);
    setFilter(value);
  };

  const sortIndicator = (key: SortKey) => (sortKey === key ? (sortDesc ? " ↓" : " ↑") : "");

  const confirmKill = async () => {
    if (!killTarget) return;
    // The confirm was open when the agent's link dropped.
    if (refuseAgentChangeWhileReconnecting(killBlocked)) {
      setKillTarget(null);
      return;
    }
    const { pid, name } = killTarget;
    const signal = killSignal;
    await killProcess(sessionId, pid, signal);
    // toast-policy: no-in-place-surface — a sent signal has no on-screen state
    toast.success(tf("process.kill.sent", { signal: signalName(signal), name, pid }));
    setKillTarget(null);
    // Reflect the kill promptly rather than waiting for the next tick.
    void refresh(false);
  };

  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title={host ? `Processes — ${host}` : "Processes"}
        description="Processes on the active host, ranked by the sorted column. Select Kill to send a signal to a process."
        size="lg"
        data-testid="monitoring-processes-panel"
      >
        {agentOutdated ? (
          <EmptyState
            title="Update the agent"
            description="This session runs on a remote agent that is too old to list or stop its processes. Update the agent on this host to manage them."
            data-testid="monitoring-processes-agent-outdated"
          />
        ) : loading && listing === null ? (
          <EmptyState
            loading
            title="Loading processes…"
            data-testid="monitoring-processes-loading"
          />
        ) : error && processes.length === 0 && !filterActive ? (
          <EmptyState
            announce
            title="Couldn't list processes"
            description={error}
            action={
              <Button
                variant="secondary"
                size="sm"
                icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
                onClick={() => refresh(true)}
                data-testid="monitoring-processes-retry"
              >
                Retry
              </Button>
            }
            data-testid="monitoring-processes-error"
          />
        ) : processes.length === 0 && !filterActive ? (
          // The host answered with no rows (#8343): say so instead of a bare header.
          <EmptyState
            title="No processes reported"
            description="The host returned an empty process list. Refresh to ask again; the list also refreshes on its own every few seconds."
            action={
              <Button
                variant="secondary"
                size="sm"
                icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
                onClick={() => refresh(true)}
                data-testid="monitoring-processes-refresh"
              >
                Refresh
              </Button>
            }
            data-testid="monitoring-processes-empty"
          />
        ) : (
          <>
            <div className="process-table__toolbar">
              <SearchInput
                size="sm"
                value={filter}
                onValueChange={onFilter}
                placeholder={searchPlaceholder("processes")}
                aria-label="Search processes by name, user or PID"
                className="process-table__filter"
                data-testid="process-filter"
                clearTestId="process-filter-clear"
              />
              {listing && (
                <p
                  className="process-table__caption"
                  role="status"
                  data-testid="process-table-caption"
                >
                  {processListCaption(listing, sorted.length, hostSort, trimmedFilter)}
                </p>
              )}
            </div>
            {cpuNote && (
              <p className="process-table__notice" data-testid="process-table-cpu-note">
                {cpuNote}
              </p>
            )}
            {killBlocked && (
              // A disabled button shows no tooltip everywhere: say it in text too.
              <p
                className="process-table__notice"
                role="status"
                data-testid="process-table-agent-reconnecting"
              >
                {agentChangesUnavailableReason()}
              </p>
            )}
            <div className="process-table" role="table" aria-label="Processes">
              <div className="process-table__head" role="row">
                <span className="process-table__col process-table__col--pid" role="columnheader">
                  PID
                </span>
                <span className="process-table__col process-table__col--name" role="columnheader">
                  Name
                </span>
                <span className="process-table__col process-table__col--user" role="columnheader">
                  User
                </span>
                <Tooltip content={CPU_SCALE_TIP} side="top">
                  <button
                    type="button"
                    className="process-table__col process-table__col--num process-table__sort"
                    role="columnheader"
                    onClick={() => onSort("cpu")}
                    data-testid="process-sort-cpu"
                  >
                    {`CPU%${listing?.cpuIsAverage ? " (avg)" : ""}${sortIndicator("cpu")}`}
                  </button>
                </Tooltip>
                <button
                  type="button"
                  className="process-table__col process-table__col--num process-table__sort"
                  role="columnheader"
                  onClick={() => onSort("mem")}
                  data-testid="process-sort-mem"
                >
                  {`MEM%${sortIndicator("mem")}`}
                </button>
                <span className="process-table__col process-table__col--action" role="columnheader">
                  <span className="sr-only">Actions</span>
                </span>
              </div>
              <div
                className="process-table__body"
                data-testid="process-table-body"
                data-order-held={holdOrder || undefined}
                onPointerEnter={() => setHovered(true)}
                onPointerLeave={() => setHovered(false)}
                onFocus={() => setFocusWithin(true)}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setFocusWithin(false);
                  }
                }}
              >
                {rows.length === 0 && (
                  <p className="process-table__no-match" data-testid="process-table-no-match">
                    {noResultsLabel("processes", trimmedFilter)}
                  </p>
                )}
                {rows.map((p) => (
                  <div
                    key={p.pid}
                    className="process-table__row"
                    role="row"
                    data-testid={`process-row-${p.pid}`}
                  >
                    <span className="process-table__col process-table__col--pid" role="cell">
                      {p.pid}
                    </span>
                    <StatusBarTip content={p.name}>
                      <span className="process-table__col process-table__col--name" role="cell">
                        {p.name}
                      </span>
                    </StatusBarTip>
                    <span className="process-table__col process-table__col--user" role="cell">
                      {p.user || "—"}
                    </span>
                    <span className="process-table__col process-table__col--num" role="cell">
                      {p.cpuPercent.toFixed(1)}
                    </span>
                    <span className="process-table__col process-table__col--num" role="cell">
                      {p.memoryPercent.toFixed(1)}
                    </span>
                    <span className="process-table__col process-table__col--action" role="cell">
                      <Tooltip
                        content={agentChangesUnavailableReason()}
                        side="left"
                        disabled={!killBlocked}
                      >
                        <Button
                          variant="danger"
                          size="xs"
                          iconOnly
                          aria-label={`Kill ${p.name} (pid ${p.pid})`}
                          icon={<Skull size={ICON_SIZE.sm} />}
                          disabled={killBlocked}
                          onClick={() => {
                            setKillSignal(DEFAULT_KILL_SIGNAL);
                            setKillTarget(p);
                          }}
                          data-testid={`process-kill-${p.pid}`}
                        />
                      </Tooltip>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </Modal>

      <ConfirmDialog
        confirmVariant="danger"
        open={killTarget !== null}
        variant="danger"
        title={t("process.kill.title")}
        icon={<Skull size={ICON_SIZE.md} />}
        message={
          killTarget
            ? tf("process.kill.message", {
                signal: signalName(killSignal),
                name: killTarget.name,
                pid: killTarget.pid,
              })
            : ""
        }
        confirmLabel={tf("process.kill.confirm", { signal: signalName(killSignal) })}
        testIdBase="confirm-kill-process"
        onConfirm={confirmKill}
        onCancel={() => setKillTarget(null)}
      >
        <div className="process-kill-signal">
          <Tooltip content={t("process.kill.windowsOnly")} side="top" disabled={!terminateOnly}>
            <Select
              value={killSignal}
              onChange={(v) => setKillSignal(v as KillSignal)}
              aria-label={t("process.kill.signalLabel")}
              data-testid="confirm-kill-process-signal"
            >
              {KILL_SIGNALS.map((signal) => (
                <SelectItem
                  key={signal}
                  value={signal}
                  disabled={!isSignalAvailable(signal, terminateOnly)}
                >
                  {signalOptionLabel(signal)}
                </SelectItem>
              ))}
            </Select>
          </Tooltip>
          {terminateOnly && (
            <p
              className="process-kill-signal__hint"
              data-testid="confirm-kill-process-windows-hint"
            >
              {t("process.kill.windowsOnly")}
            </p>
          )}
          {isDestructiveSignal(killSignal) && (
            <p
              className="process-kill-signal__warning"
              role="alert"
              data-testid="confirm-kill-process-destructive"
            >
              {t(
                killSignal === "kill"
                  ? "process.kill.destructive.kill"
                  : "process.kill.destructive.stop"
              )}
            </p>
          )}
        </div>
      </ConfirmDialog>
    </>
  );
}
