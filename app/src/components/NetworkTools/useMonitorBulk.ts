import { createElement, useCallback } from "react";
import { Pause, Play } from "lucide-react";
import type { BulkRowMenuItemsProps } from "@/components/Sidebar/BulkRowMenuItems";
import { bulkRunItem } from "@/components/Sidebar/bulkRunItems";
import { StopIcon } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { ListSelection } from "@/hooks/useListSelection";
import { t } from "@/i18n/catalog";
import type { HttpMonitorState } from "@/types/network";
import { hostChoice } from "@/utils/hostChoice";
import type { MonitorFolders, MonitorListRow } from "./monitorFolders";
import { MONITOR_GROUP } from "./monitorFolders";
import { monitorRunActions, type MonitorRunControl } from "./monitorRow";

// The bulk menu's test id stem, one literal so the testid catalog sees it.
const monitorBulkTestIdPrefix = "monitor-bulk";

/** What {@link useMonitorBulk} needs. */
export interface MonitorBulkSources {
  selection: ListSelection<MonitorListRow>;
  /** Every monitor shown, for the selection's states. */
  monitors: readonly HttpMonitorState[];
  /** What a row's run control does, per control. */
  runs: Record<MonitorRunControl, (id: string) => unknown>;
  folderTree: MonitorFolders;
  /** Ask once, then delete the monitors with one Undo. */
  removeMany: (monitors: readonly HttpMonitorState[]) => void;
  /** Delete one monitor, the row's own flow. */
  removeOne: (id: string) => void;
}

/** Whether a monitor can do `control` now, where it runs. */
const can = (control: MonitorRunControl) => (monitor: HttpMonitorState) =>
  monitorRunActions(monitor, hostChoice(monitor.config.host))[control];

/**
 * What a monitor row's Delete, Space and menu do with the multi-selection
 * (#9935), as a service row's do (#9698, #9818): on a row of a
 * multi-selection they act on the whole selection; elsewhere on the row
 * alone. Its bulk menu starts, pauses and stops the selection, moves it to a
 * folder and deletes it, through the shared bulk menu and run items.
 */
export function useMonitorBulk({
  selection,
  monitors,
  runs,
  folderTree,
  removeMany,
  removeOne,
}: MonitorBulkSources) {
  const { targetsFor, bulkCountOf } = selection;
  const clear = selection.selection.clearSelection;

  /** The monitors of the selection the row of `id` is in, else itself. */
  const monitorsOf = useCallback(
    (id: string): HttpMonitorState[] => {
      const ids = new Set(targetsFor(id));
      return monitors.filter((m) => ids.has(m.config.id));
    },
    [targetsFor, monitors]
  );

  const runEach = useCallback(
    (control: MonitorRunControl) => (acting: readonly HttpMonitorState[]) => {
      // Each run tells its own failure, with Retry, as its row's does.
      for (const monitor of acting) void runs[control](monitor.config.id);
    },
    [runs]
  );

  /** Delete the row, or the selection it is part of: one confirm, one Undo. */
  const remove = useCallback(
    (id: string) => {
      const chosen = monitorsOf(id);
      if (chosen.length > 1) removeMany(chosen);
      else removeOne(id);
    },
    [monitorsOf, removeMany, removeOne]
  );

  /** The bulk menu of a row in a multi-selection, else none. */
  const bulkOf = useCallback(
    (id: string): BulkRowMenuItemsProps | undefined => {
      const count = bulkCountOf(id);
      if (count === 0) return undefined;
      const chosen = monitorsOf(id);
      const icon = (glyph: typeof Play) => createElement(glyph, { size: ICON_SIZE.sm });
      const folders = folderTree.targets[MONITOR_GROUP];
      return {
        count,
        nouns: "monitors",
        runItems: [
          bulkRunItem({
            id: "start",
            acting: chosen.filter(can("resume")),
            selected: chosen.length,
            icon: icon(Play),
            run: runEach("resume"),
            noneReason: t("service.bulk.noneStopped"),
          }),
          bulkRunItem({
            id: "pause",
            acting: chosen.filter(can("pause")),
            selected: chosen.length,
            icon: icon(Pause),
            run: runEach("pause"),
            noneReason: t("service.bulk.noneRunning"),
          }),
          bulkRunItem({
            id: "stop",
            acting: chosen.filter(can("stop")),
            selected: chosen.length,
            icon: createElement(StopIcon, { size: ICON_SIZE.sm }),
            run: runEach("stop"),
            noneReason: t("service.bulk.noneRunning"),
          }),
        ],
        ...(folders.length > 0
          ? {
              folderTargets: folders,
              onMoveToFolder: (folderId: string | null) => {
                folderTree.actions[MONITOR_GROUP].moveItemsToFolder(targetsFor(id), folderId);
                clear();
              },
            }
          : {}),
        onDelete: () => remove(id),
        testIdPrefix: monitorBulkTestIdPrefix,
      };
    },
    [bulkCountOf, monitorsOf, folderTree, targetsFor, clear, remove, runEach]
  );

  /**
   * Space on a row of a multi-selection: start what is stopped or paused,
   * else stop what runs. Whether it did; elsewhere the row's own run control
   * takes Space.
   */
  const runSelection = useCallback(
    (id: string): boolean => {
      if (bulkCountOf(id) === 0) return false;
      const chosen = monitorsOf(id);
      const startable = chosen.filter(can("resume"));
      if (startable.length > 0) {
        runEach("resume")(startable);
        return true;
      }
      const stoppable = chosen.filter(can("stop"));
      if (stoppable.length === 0) return false;
      runEach("stop")(stoppable);
      return true;
    },
    [bulkCountOf, monitorsOf, runEach]
  );

  return { remove, bulkOf, runSelection };
}
