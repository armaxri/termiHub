import { createElement, useCallback } from "react";
import { Pause, Play } from "lucide-react";
import type { BulkRowMenuItemsProps } from "@/components/Sidebar/BulkRowMenuItems";
import {
  bulkRunItem,
  type BulkLeftCause,
  type BulkLeftWait,
} from "@/components/Sidebar/bulkRunItems";
import { StopIcon } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { ListSelection } from "@/hooks/useListSelection";
import { t } from "@/i18n/catalog";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { HttpMonitorState } from "@/types/network";
import { hostChoice } from "@/utils/hostChoice";
import { monitorServiceState } from "@/utils/serviceState";
import type { MonitorFolders, MonitorListRow } from "./monitorFolders";
import { MONITOR_GROUP } from "./monitorFolders";
import {
  monitorOfflineAgent,
  monitorRunActions,
  monitorStartHeldBack,
  type MonitorRunControl,
} from "./monitorRow";

// The bulk menu's test id stem, one literal so the testid catalog sees it.
const monitorBulkTestIdPrefix = "monitor-bulk";

/** What {@link useMonitorBulk} needs. */
export interface MonitorBulkSources {
  selection: ListSelection<MonitorListRow>;
  /** Every monitor shown, for the selection's states. */
  monitors: readonly HttpMonitorState[];
  /** The remote agents, for which monitors wait for theirs to connect (#10225). */
  agents: readonly Pick<RemoteAgentDefinition, "id" | "name" | "connectionState">[];
  /** What a row's run control does, per control. */
  runs: Record<MonitorRunControl, (id: string) => unknown>;
  folderTree: MonitorFolders;
  /** Ask once, then delete the monitors with one Undo. */
  removeMany: (monitors: readonly HttpMonitorState[]) => void;
  /** Delete one monitor, the row's own flow. */
  removeOne: (id: string) => void;
}

type Agents = MonitorBulkSources["agents"];

/**
 * Whether a monitor can do `control` now, where it runs: not Start one its
 * offline agent would refuse again (#10225), as its row's Start (#10222).
 */
const can = (control: MonitorRunControl, agents: Agents) => (monitor: HttpMonitorState) =>
  monitorRunActions(monitor, hostChoice(monitor.config.host), monitorOfflineAgent(monitor, agents))[
    control
  ];

/**
 * Why a monitor can't do `control`, when it is not simply in that state
 * already (#9969): one termiHub cannot read where it runs must be set up
 * again before it can start; one its agent refused waits for that agent to
 * connect (#10225); one that stops is stopping; one that is paused is already
 * paused.
 */
const whyNot =
  (control: MonitorRunControl, agents: Agents) =>
  (monitor: HttpMonitorState): BulkLeftCause | BulkLeftWait | null => {
    const state = monitorServiceState(monitor);
    if (state === "stopping") return "stopping";
    if (control === "resume") {
      const agent = monitorOfflineAgent(monitor, agents);
      if (agent !== undefined && monitorStartHeldBack(monitor, agent)) {
        return { cause: "agentOffline", agent };
      }
      const halted = state === "stopped" || state === "error";
      return halted && hostChoice(monitor.config.host).kind === "unreadable" ? "setUpAgain" : null;
    }
    if (control === "pause" && state === "running" && monitor.paused) return "paused";
    return null;
  };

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
  agents,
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
            items: chosen,
            acts: can("resume", agents),
            whyNot: whyNot("resume", agents),
            icon: icon(Play),
            run: runEach("resume"),
            noneReason: t("service.bulk.noneStopped"),
          }),
          bulkRunItem({
            id: "pause",
            items: chosen,
            acts: can("pause", agents),
            whyNot: whyNot("pause", agents),
            icon: icon(Pause),
            run: runEach("pause"),
            noneReason: t("service.bulk.noneRunning"),
          }),
          bulkRunItem({
            id: "stop",
            items: chosen,
            acts: can("stop", agents),
            whyNot: whyNot("stop", agents),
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
    [bulkCountOf, monitorsOf, agents, folderTree, targetsFor, clear, remove, runEach]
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
      const startable = chosen.filter(can("resume", agents));
      if (startable.length > 0) {
        runEach("resume")(startable);
        return true;
      }
      const stoppable = chosen.filter(can("stop", agents));
      if (stoppable.length === 0) return false;
      runEach("stop")(stoppable);
      return true;
    },
    [bulkCountOf, monitorsOf, agents, runEach]
  );

  return { remove, bulkOf, runSelection };
}
