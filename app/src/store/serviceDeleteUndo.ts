import { toast } from "@/components/ui";
import { fireAndForget } from "@/utils/frontendLog";
import { showUndoToast } from "@/utils/undoableDelete";

/**
 * What the Undo of a delete does with a service that was running when it was
 * deleted (#9553): the one switch point, the same for tunnels and file servers.
 *
 * `true`: Undo puts it back "as it was" and starts it again, with its normal
 * start feedback. `false`: it comes back stopped, and a toast says so and
 * offers Start. `true` is the review's recommendation, pending the
 * maintainer's confirmation.
 */
export const UNDO_RESTARTS_RUNNING: boolean = true;

/** A service delete that the user can undo: a tunnel or a file server. */
export interface ServiceDelete {
  /** The name the toasts show, e.g. `db` or `tunnel` when it has none. */
  name: string;
  /** The name in a sentence, e.g. `"db"` or `the tunnel`. */
  label: string;
  /** `data-testid` of the Undo toast; its button gets `<testId>-undo`. */
  testId: string;
  /** Whether it was running (or starting) when it was deleted. */
  wasRunning: boolean;
  /** Delete it; the backend keeps it for the undo. */
  remove: () => Promise<void>;
  /** Bring it back at its place, as the backend kept it. */
  restore: () => Promise<void>;
  /** Start it as its row's Start does; that reports its own failure. */
  start: () => Promise<void>;
  /** Whether to offer Undo (default `true`). */
  undoable?: boolean;
  /** Tell that the delete failed; the "Deleting …" toast `toastId` is still up. */
  failed: (err: unknown, toastId: string | number) => void;
}

/**
 * Delete a service the one way every service kind does (#9553): a
 * "Deleting …" toast that turns into the "Deleted …" toast with Undo.
 * Rejects when the delete failed, after `failed` told it.
 */
export async function deleteServiceWithUndo(service: ServiceDelete): Promise<void> {
  const toastId = toast.loading(`Deleting ${service.name}…`);
  try {
    await service.remove();
  } catch (err) {
    service.failed(err, toastId);
    throw err;
  }
  if (service.undoable === false) {
    toast.dismiss(toastId);
    return;
  }
  showUndoToast(`Deleted ${service.name}`, {
    id: toastId,
    testId: service.testId,
    onUndo: () => void undoServiceDelete(service),
  });
}

/**
 * The Undo of a service delete: bring it back at its place, then start it
 * again when it was running ({@link UNDO_RESTARTS_RUNNING}; `restartsRunning`
 * only for tests of the other choice).
 */
export async function undoServiceDelete(
  service: ServiceDelete,
  restartsRunning: boolean = UNDO_RESTARTS_RUNNING
): Promise<void> {
  try {
    await service.restore();
  } catch (err) {
    toast.failure({
      title: `Couldn't restore ${service.label}`,
      reason: err,
      retry: () => void undoServiceDelete(service, restartsRunning),
    });
    return;
  }
  if (!service.wasRunning) return;
  if (restartsRunning) {
    // The start tells its own failure, on the service's row.
    fireAndForget(service.start(), "start a service again after its Undo");
    return;
  }
  // toast-policy: explains-outcome — it is back, but no longer runs
  toast.info(`Restored ${service.name}, stopped`, {
    testId: `${service.testId}-restored-stopped`,
    action: {
      label: "Start",
      onClick: () => fireAndForget(service.start(), "start a restored service"),
    },
  });
}
