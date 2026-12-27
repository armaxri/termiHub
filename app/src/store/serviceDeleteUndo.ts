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

/** A {@link ServiceDelete} before its caller says how a failure is told. */
export type ServiceRemoval = Omit<ServiceDelete, "failed">;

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

/** What a bulk delete of services of one kind says and does (#9698). */
export interface ServiceBulkDelete {
  /** How the toasts name several, e.g. `3 tunnels`. */
  nameOf: (count: number) => string;
  /** `data-testid` of the Undo toast; its button gets `<testId>-undo`. */
  testId: string;
  /**
   * Tell that a delete failed; the "Deleting …" toast `toastId` is still up.
   * `left` are the services not deleted, the failed one first.
   */
  failed: (err: unknown, toastId: string | number, left: readonly ServiceRemoval[]) => void;
}

/**
 * Delete several services of one kind the way one goes (#9698): one
 * "Deleting …" toast, each deleted in turn, then one "Deleted …" toast whose
 * one Undo brings them all back (and starts again what ran,
 * {@link UNDO_RESTARTS_RUNNING}). A failure stops there: `failed` tells it
 * with what is left, and the Undo still covers what went. Rejects then.
 */
export async function deleteServicesWithUndo(
  services: readonly ServiceRemoval[],
  bulk: ServiceBulkDelete
): Promise<void> {
  if (services.length === 1) {
    return deleteServiceWithUndo({
      ...services[0],
      failed: (err, toastId) => bulk.failed(err, toastId, services),
    });
  }
  if (services.length === 0) return;
  const toastId = toast.loading(`Deleting ${bulk.nameOf(services.length)}…`);
  const gone: ServiceRemoval[] = [];
  let failure: { err: unknown } | undefined;
  for (const [index, service] of services.entries()) {
    try {
      await service.remove();
      gone.push(service);
    } catch (err) {
      failure = { err };
      bulk.failed(err, toastId, services.slice(index));
      break;
    }
  }
  if (gone.length > 0) {
    showUndoToast(`Deleted ${gone.length === 1 ? gone[0].name : bulk.nameOf(gone.length)}`, {
      // The "Deleting …" toast turns into it, unless it tells the failure.
      ...(failure ? {} : { id: toastId }),
      testId: bulk.testId,
      onUndo: () => void undoServiceDeletes(gone),
    });
  }
  if (failure) throw failure.err;
}

/** The one Undo of a bulk delete: each back in the reverse order they went. */
async function undoServiceDeletes(gone: readonly ServiceRemoval[]): Promise<void> {
  for (const service of [...gone].reverse()) await undoServiceDelete(service);
}

/**
 * The Undo of a service delete: bring it back at its place, then start it
 * again when it was running ({@link UNDO_RESTARTS_RUNNING}; `restartsRunning`
 * only for tests of the other choice).
 */
export async function undoServiceDelete(
  service: ServiceRemoval,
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
