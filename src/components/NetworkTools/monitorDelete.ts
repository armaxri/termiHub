import { create } from "zustand";
import { toast } from "@/components/ui";
import { tf, type MessageId } from "@/i18n/catalog";
import { networkHttpMonitorRemove } from "@/services/networkApi";
import { listHttpMonitorChecks } from "@/services/networkHistoryApi";
import type { HttpMonitorState } from "@/types/network";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { deferDelete, isDeleteUndone, showUndoToast } from "@/utils/undoableDelete";
import { useMonitorDownAlerts } from "./monitorDownAlerts";
import { monitorRowName } from "./monitorRow";

interface DeletedMonitors {
  /** Monitors deleted (or inside their undo window): no list shows them. */
  ids: string[];
  hide: (id: string) => void;
  show: (id: string) => void;
}

/**
 * Monitors the user deleted (#6831). A delete hides the monitor at once and
 * removes it, with its recorded checks, only once the Undo window ends; an
 * Undo shows it again untouched. A removed id stays here: ids are never reused.
 */
export const useDeletedMonitors = create<DeletedMonitors>((set) => ({
  ids: [],
  hide: (id) => set((s) => (s.ids.includes(id) ? s : { ids: [...s.ids, id] })),
  show: (id) => set((s) => ({ ids: s.ids.filter((d) => d !== id) })),
}));

/** `monitors` without the deleted ones. */
export function withoutDeleted(monitors: HttpMonitorState[], ids: string[]): HttpMonitorState[] {
  return ids.length === 0 ? monitors : monitors.filter((m) => !ids.includes(m.config.id));
}

/** The monitors a list shows: all but the deleted ones. */
export function useShownMonitors(monitors: HttpMonitorState[]): HttpMonitorState[] {
  const ids = useDeletedMonitors((s) => s.ids);
  return withoutDeleted(monitors, ids);
}

/** "Deleted monitor “Shop” and its 1,204 recorded checks." */
export function deletedMonitorMessage(name: string, checks: number | null): string {
  if (!checks) return tf("monitor.deleted", { name });
  const key: MessageId =
    checks === 1 ? "monitor.deleted.checks.one" : "monitor.deleted.checks.other";
  return tf(key, { name, count: checks.toLocaleString("en-US") });
}

/**
 * Delete `monitor` with Undo (#6831), the one path for the sidebar row's
 * menu and the monitor page. The toast names it and how many recorded checks
 * go with it; the backend forgets them only once the Undo window ends.
 */
export async function deleteMonitorWithUndo(monitor: HttpMonitorState): Promise<void> {
  const id = monitor.config.id;
  const name = monitorRowName(monitor);
  let checks: number | null = null;
  try {
    checks = (await listHttpMonitorChecks(id)).length;
  } catch (err) {
    frontendLog("http_monitor", `Failed to count checks of ${id}: ${errorMessage(err)}`);
  }
  const deleted = useDeletedMonitors.getState();
  deleted.hide(id);
  // A deleted monitor needs no attention.
  useMonitorDownAlerts.getState().clear(id);
  const deferred = deferDelete(() => networkHttpMonitorRemove(id));
  deferred.promise.catch((err) => {
    if (isDeleteUndone(err)) return;
    deleted.show(id);
    frontendLog("http_monitor", `Failed to delete monitor ${id}: ${errorMessage(err)}`);
    toast.failure({ title: "Couldn't delete monitor", reason: err });
  });
  showUndoToast(deletedMonitorMessage(name, checks), {
    testId: "monitor-delete-undo-toast",
    onUndo: () => {
      if (deferred.cancel()) deleted.show(id);
      else toast.error(tf("monitor.deleted.already", { name }));
    },
  });
}
