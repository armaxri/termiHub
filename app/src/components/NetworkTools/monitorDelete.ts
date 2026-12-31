import { useUndoableDelete, type UndoableDelete } from "@/hooks/useUndoableDelete";
import { t, tf, type MessageId } from "@/i18n/catalog";
import { networkHttpMonitorRemove } from "@/services/networkApi";
import { listHttpMonitorChecks } from "@/services/networkHistoryApi";
import type { HttpMonitorState } from "@/types/network";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import {
  alreadyDeletedManyMessage,
  alreadyDeletedMessage,
  deleteFailedManyTitle,
  deleteFailedTitle,
  deleteTitleMany,
} from "@/utils/deleteWording";
import { bulkNamesList } from "@/components/Sidebar/connectionSelection";
import { createHiddenSet, deleteWithUndo } from "@/utils/undoableDelete";
import { useMonitorDownAlerts } from "./monitorDownAlerts";
import { monitorRowName } from "./monitorRow";

/**
 * Monitors the user deleted (#6831). A delete hides the monitor at once and
 * removes it, with its recorded checks, only once the Undo window ends; an
 * Undo shows it again untouched. A removed id stays here: ids are never reused.
 */
export const useDeletedMonitors = createHiddenSet();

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
  // A deleted monitor needs no attention.
  useMonitorDownAlerts.getState().clear(id);
  deleteWithUndo({
    hidden: useDeletedMonitors,
    id,
    commit: () => networkHttpMonitorRemove(id),
    message: deletedMonitorMessage(name, checks),
    failureTitle: deleteFailedTitle("monitor", name),
    alreadyDeleted: alreadyDeletedMessage("monitor", name),
    testId: "monitor-delete-undo-toast",
  });
}

/**
 * The monitor delete flow (#7909): the shared confirmation, then
 * {@link deleteMonitorWithUndo}. Used by the sidebar row and the monitor page.
 */
export function useMonitorDelete(
  onDeleted?: (monitor: HttpMonitorState) => void
): UndoableDelete<HttpMonitorState> {
  return useUndoableDelete<HttpMonitorState>({
    entity: "monitor",
    describe: (monitor) => ({
      name: monitorRowName(monitor),
      details: [t("monitor.delete.details")],
    }),
    removal: { removeWithUndo: (monitor) => deleteMonitorWithUndo(monitor) },
    onDeleted,
  });
}

/**
 * Delete several monitors with one Undo (a multi-selection, #9935): one toast
 * names how many; their checks go only once the Undo window ends.
 */
export function deleteMonitorsWithUndo(monitors: readonly HttpMonitorState[]): void {
  const ids = monitors.map((m) => m.config.id);
  for (const id of ids) useMonitorDownAlerts.getState().clear(id);
  deleteWithUndo({
    hidden: useDeletedMonitors,
    id: ids,
    commit: () => Promise.all(ids.map((id) => networkHttpMonitorRemove(id))).then(() => undefined),
    message: tf("monitor.deleted.many", { count: ids.length }),
    failureTitle: deleteFailedManyTitle("monitor", ids.length),
    alreadyDeleted: alreadyDeletedManyMessage("monitor", ids.length),
    testId: "monitor-delete-undo-toast",
  });
}

/**
 * The delete of a multi-selection of monitors (#9935), as Services deletes
 * one (#9698): one confirm that names them, always asked, then one Undo.
 */
export function useMonitorDeleteMany(
  onDeleted?: () => void
): UndoableDelete<readonly HttpMonitorState[]> {
  return useUndoableDelete<readonly HttpMonitorState[]>({
    entity: "monitor",
    describe: (monitors) => ({
      name: "",
      title: deleteTitleMany("monitor", monitors.length),
      details: [
        `${bulkNamesList(monitors.map(monitorRowName))}.`,
        t("monitor.delete.details.many"),
      ],
      alwaysAsk: true,
    }),
    removal: { removeWithUndo: (monitors) => deleteMonitorsWithUndo(monitors) },
    onDeleted: () => onDeleted?.(),
  });
}
