import { useCallback, useEffect, useRef, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { DiagnosticStatus } from "@/types/network";
import { errorMessage } from "@/utils/errorMessage";
import { parseBackendError } from "@/utils/backendErrorCode";
import { frontendLog } from "@/utils/frontendLog";
import { toast } from "@/components/ui/Toast/toast";
import { createTaskEventGate } from "./taskEventGate";

/** Context handed to {@link UseNetworkTaskOptions.subscribe}. */
export interface NetworkTaskContext {
  /**
   * Run `handler` when the event of task `taskId` belongs to the active run.
   * Before the start command's id has round-tripped back, events are buffered
   * and only the started task's are replayed: an early result/error isn't
   * dropped (the listeners-before-start race that left panels stuck on
   * "running"), and a late complete/error of an earlier task can't end this
   * run (#6362).
   */
  forTask: (taskId: string, handler: () => void) => void;
  /** Register an unlisten fn so it is torn down when the run ends. */
  register: (unlisten: UnlistenFn) => void;
  /**
   * End the run with a terminal status, and for an error its message and the
   * failure's machine slug when the backend sent one (#6846).
   */
  finish: (status: "completed" | "error", message?: string, code?: string) => void;
}

/**
 * Say that stopping a run failed (#9810): a failure toast titled `title`
 * ("Couldn't stop the trace"), since the run carries on and the panel still
 * shows it running. Shared by every network tool's Stop, so a failed Stop
 * reads the same everywhere.
 */
export function reportStopFailed(title: string, logScope: string, err: unknown): void {
  frontendLog(logScope, `Cancel failed: ${errorMessage(err)}`);
  toast.failure({ title, reason: err });
}

/** Options for {@link useNetworkTask}. */
export interface UseNetworkTaskOptions {
  /** Launch the backend task; resolves to its task id. */
  start: () => Promise<string>;
  /** Cancel a running task by id. */
  cancel: (taskId: string) => Promise<void>;
  /**
   * Register all event listeners for the run. Called BEFORE {@link start} so no
   * early event can be missed. Use `register` for each listener so teardown is
   * automatic, and call `finish` from the complete/error handlers.
   */
  subscribe: (ctx: NetworkTaskContext) => Promise<void>;
  /** Clear per-run result state before a new run starts. */
  onReset?: () => void;
  /** Scope used for {@link frontendLog} messages. */
  logScope: string;
  /** The failure title of a Stop that failed: "Couldn't stop the trace" (#9810). */
  stopFailedTitle: string;
}

/** Lifecycle of a streaming network diagnostic (port scan, traceroute, …). */
export interface UseNetworkTask {
  status: DiagnosticStatus;
  error: string | null;
  /** The machine slug of {@link error} (`dns`, `timeout`, …), when known (#6846). */
  errorCode: string | null;
  /** Start a new run. */
  run: () => Promise<void>;
  /**
   * Cancel the active run (reported as "canceled"). A cancel that fails keeps
   * the run running and says so (#9810).
   */
  stop: () => Promise<void>;
}

/**
 * Drive a streaming, cancellable backend diagnostic that emits result/complete/
 * error events keyed by a task id.
 *
 * Centralises the lifecycle shared by the network-tools panels: it registers
 * listeners *before* the start command (closing the event race), filters events
 * to the active task, tears listeners down on completion/error/stop, and cancels
 * any in-flight task on unmount. Panels supply the backend calls and their own
 * result-state handling via {@link UseNetworkTaskOptions.subscribe}.
 *
 * Stop is reported as "canceled" once the cancel succeeds and the listeners are
 * removed, so a late complete event can't override it — suitable for tasks whose stop is final
 * (port scan, traceroute). Tasks that need post-cancel data (e.g. ping's final
 * stats) keep their own handler instead.
 */
export function useNetworkTask({
  start,
  cancel,
  subscribe,
  onReset,
  logScope,
  stopFailedTitle,
}: UseNetworkTaskOptions): UseNetworkTask {
  const [status, setStatus] = useState<DiagnosticStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const taskIdRef = useRef<string | null>(null);
  const unlistenersRef = useRef<UnlistenFn[]>([]);
  // Run token: bumped by every run and by unmount, so a run resuming
  // after an await can tell it was superseded or orphaned.
  const runTokenRef = useRef(0);
  const mountedRef = useRef(true);
  // Hold the latest cancel fn for the unmount cleanup without re-running it.
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;

  const teardown = useCallback(() => {
    unlistenersRef.current.forEach((un) => un());
    unlistenersRef.current = [];
    taskIdRef.current = null;
  }, []);

  const run = useCallback(async () => {
    setStatus("running");
    setError(null);
    onReset?.();
    teardown();

    const token = ++runTokenRef.current;
    let finished = false;
    const gate = createTaskEventGate();
    const isCurrent = () => mountedRef.current && runTokenRef.current === token;

    const ctx: NetworkTaskContext = {
      forTask: gate.deliver,
      register: (un) => {
        // Registered after the run was abandoned: nothing will tear it down later.
        if (!isCurrent() || finished) {
          un();
          return;
        }
        unlistenersRef.current.push(un);
      },
      finish: (next, message, code) => {
        if (!isCurrent()) return;
        finished = true;
        gate.close();
        if (message != null) {
          setError(message);
          setErrorCode(code ?? null);
        }
        setStatus(next);
        teardown();
      },
    };

    try {
      await subscribe(ctx);
      if (!isCurrent()) {
        // Unmounted or superseded before start: never launch the task. The
        // listeners it registered were already torn down by the unmount or by
        // the newer run's teardown(); later ones are dropped by register().
        return;
      }
      const id = await start();
      if (!isCurrent()) {
        // Nobody is left to cancel this task: cancel it here.
        void cancelRef
          .current(id)
          .catch((err: unknown) =>
            frontendLog(logScope, `cancel abandoned task ${id} failed: ${errorMessage(err)}`)
          );
        return;
      }
      // A run that already finished must not re-arm the id of its ended task.
      if (finished) return;
      taskIdRef.current = id;
      // Replays this task's early events; a replayed complete/error finishes
      // the run here, and its teardown forgets the ended task's id again.
      gate.bind(id);
    } catch (err) {
      gate.close();
      if (!isCurrent()) return;
      // A command rejection carries its code on the IPC envelope (#6846).
      const parsed = parseBackendError(err);
      setError(parsed.message);
      setErrorCode(parsed.code ?? null);
      setStatus("error");
      teardown();
      frontendLog(logScope, `Task failed: ${errorMessage(err)}`);
    }
  }, [start, subscribe, onReset, teardown, logScope]);

  const stop = useCallback(async () => {
    const id = taskIdRef.current;
    if (!id) return;
    try {
      await cancel(id);
    } catch (err) {
      // The run may still be going (on an agent, say): keep it running and
      // its listeners attached, and never claim it stopped (#9810).
      reportStopFailed(stopFailedTitle, logScope, err);
      return;
    }
    // Superseded by a newer run while the cancel was in flight.
    if (taskIdRef.current !== id) return;
    setStatus("canceled");
    teardown();
  }, [cancel, teardown, logScope, stopFailedTitle]);

  // Cancel any in-flight task and drop listeners on unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (taskIdRef.current) {
        const taskId = taskIdRef.current;
        // Best-effort: the panel is gone, so there is no UI left to report to.
        void cancelRef
          .current(taskId)
          .catch((err: unknown) =>
            frontendLog(
              "network_task",
              `cancel task ${taskId} on unmount failed: ${errorMessage(err)}`
            )
          );
      }
      teardown();
    };
  }, [teardown]);

  return { status, error, errorCode, run, stop };
}
