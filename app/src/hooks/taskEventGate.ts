/**
 * Routes a streaming network task's events to the run that started it.
 *
 * A run learns its backend task id only when the start command answers, but
 * the backend may emit events before that. While the id is pending the gate
 * buffers every event; {@link TaskEventGate.bind} then replays only the events
 * of the bound task and drops the rest. So a late complete/error from an
 * earlier task (e.g. the canceled-complete of the run the user just stopped)
 * cannot end the new run, and the new task's own early events are not lost
 * (#6362).
 */
export interface TaskEventGate {
  /** Apply `handler` if the event belongs to this run (buffered while the id is pending). */
  deliver: (taskId: string, handler: () => void) => void;
  /** Bind the run's task id and replay its buffered events. */
  bind: (taskId: string) => void;
  /** End the run: drop buffered events and ignore any further ones. */
  close: () => void;
}

/** Create a gate for one run. See {@link TaskEventGate}. */
export function createTaskEventGate(): TaskEventGate {
  let boundId: string | null = null;
  let closed = false;
  let pending: { taskId: string; handler: () => void }[] = [];

  return {
    deliver(taskId, handler) {
      if (closed) return;
      if (boundId === null) {
        pending.push({ taskId, handler });
      } else if (taskId === boundId) {
        handler();
      }
    },
    bind(taskId) {
      if (closed || boundId !== null) return;
      boundId = taskId;
      const queued = pending;
      pending = [];
      for (const event of queued) {
        // A replayed complete/error may close the run; stop replaying then.
        if (closed) break;
        if (event.taskId === taskId) event.handler();
      }
    },
    close() {
      closed = true;
      pending = [];
    },
  };
}
