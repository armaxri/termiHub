import { useCallback } from "react";
import type { BulkRowMenuItemsProps } from "@/components/Sidebar/BulkRowMenuItems";
import { useListSelection, type ListSelection } from "@/hooks/useListSelection";
import { serviceItemKey } from "@/store/savedRows";
import { captureDeleteFocus } from "@/utils/deleteFocus";
import type { ServiceKind } from "@/utils/serviceModel";
import type { ServiceEntry, ServiceRow } from "@/utils/serviceRows";
import type { ServiceLifecycleConfirm } from "@/hooks/useServiceLifecycleConfirm";
import { useServiceBulkRuns } from "./useServiceBulkRuns";
import type { useFileServerActions } from "./useFileServerActions";
import type { ServiceFolders } from "./useServiceFolders";
import type { useTunnelActions } from "./useTunnelActions";

/**
 * The id a row joins the multi-selection by (#9698): a service at its group's
 * top or in its folders. A chained hop goes with its parent and an offline
 * agent's service cannot move to a folder, so neither joins; nor do group
 * lines, agent lines and folders.
 */
function selectableId(row: ServiceRow): string | null {
  if (row.type !== "service" || row.inAgent !== undefined || row.entry.parentId !== undefined) {
    return null;
  }
  return serviceItemKey(row.entry.model.kind, row.entry.model.id);
}

/** The group (kind) of a selection id, `tunnel:<id>` → `tunnel`. */
const groupOf = (key: string) => key.slice(0, key.indexOf(":"));

/** The group (kind) a selection is in, `undefined` while it is empty. */
export function selectionGroupOf(keys: ReadonlySet<string>): string | undefined {
  const [first] = keys;
  return first === undefined ? undefined : groupOf(first);
}

/** The service id of a selection id, `tunnel:<id>` → `<id>`. */
const idOfKey = (key: string) => key.slice(key.indexOf(":") + 1);

/**
 * The Services list's multi-selection (#9698), the one every foldered list has
 * (#9685): the shared `useListSelection`, kept within one group.
 */
export function useServiceSelection(rows: readonly ServiceRow[]): ListSelection<ServiceRow> {
  return useListSelection(rows, selectableId, groupOf);
}

const NOUNS: Record<ServiceKind, string> = { tunnel: "tunnels", fileServer: "file servers" };
/** A service row's `data-testid` before its id (`serviceRowTestIds`). */
const ROW_PREFIX: Record<ServiceKind, string> = {
  tunnel: "tunnel-item-",
  fileServer: "server-item-",
};
// The bulk menu's test id stems, one literal each so the testid catalog (and
// with it the harness's drift guard) sees both families.
const tunnelBulkTestIdPrefix = "tunnel-bulk";
const serverBulkTestIdPrefix = "server-bulk";

/** What {@link useServiceBulkActions} needs. */
export interface ServiceBulkSources {
  selection: ListSelection<ServiceRow>;
  tunnelActions: ReturnType<typeof useTunnelActions>;
  serverActions: ReturnType<typeof useFileServerActions>;
  folderTree: ServiceFolders;
  /** The list's `role="tree"` element, looked up afresh: where focus goes after a delete. */
  list: () => Element | null;
  /** Every service of the list, for what the selection's run items act on (#9818). */
  entries: readonly ServiceEntry[];
  /** Stop N and Restart N ask as Stop all does (#9818). */
  lifecycle: Pick<ServiceLifecycleConfirm, "requestStopAll">;
}

/**
 * What a service row's Delete, Space and menu do with the selection (#9698):
 * on a row of a multi-selection they act on the whole selection, as in
 * Connections (#6838); elsewhere on the row alone. The bulk menu starts,
 * stops and restarts the selection too (#9818).
 */
export function useServiceBulkActions({
  selection,
  tunnelActions,
  serverActions,
  folderTree,
  list,
  entries,
  lifecycle,
}: ServiceBulkSources) {
  const { targetsFor, bulkCountOf } = selection;
  const clear = selection.selection.clearSelection;
  const runs = useServiceBulkRuns({ entries, targetsFor, lifecycle });
  const { runItemsOf } = runs;

  /** Delete the row, or the selection it is part of: one confirm, one Undo. */
  const remove = useCallback(
    (kind: ServiceKind, id: string) => {
      const ids = targetsFor(serviceItemKey(kind, id)).map(idOfKey);
      const actions = kind === "tunnel" ? tunnelActions : serverActions;
      // Focus goes on to the next row, and back after Undo (#9723).
      const focus = captureDeleteFocus(
        list,
        ids.map((v) => `${ROW_PREFIX[kind]}${v}`)
      );
      if (ids.length > 1) actions.removeMany(ids, focus);
      else actions.remove(id, focus);
    },
    [targetsFor, tunnelActions, serverActions, list]
  );

  /** The bulk menu of a row in a multi-selection, else none. */
  const bulkOf = useCallback(
    (kind: ServiceKind, id: string): BulkRowMenuItemsProps | undefined => {
      const key = serviceItemKey(kind, id);
      const count = bulkCountOf(key);
      if (count === 0) return undefined;
      const folders = folderTree.targets[kind];
      return {
        count,
        nouns: NOUNS[kind],
        runItems: runItemsOf(kind, id),
        ...(folders.length > 0
          ? {
              folderTargets: folders,
              onMoveToFolder: (folderId: string | null) => {
                folderTree.actions[kind].moveItemsToFolder(targetsFor(key).map(idOfKey), folderId);
                clear();
              },
            }
          : {}),
        onDelete: () => remove(kind, id),
        testIdPrefix: kind === "tunnel" ? tunnelBulkTestIdPrefix : serverBulkTestIdPrefix,
      };
    },
    [bulkCountOf, targetsFor, folderTree, clear, remove, runItemsOf]
  );

  /**
   * Space on a row of a multi-selection (#9818): run the selection. Whether
   * it did; on any other row the row's own run control takes Space.
   */
  const runSelection = useCallback(
    (kind: ServiceKind, id: string): boolean =>
      bulkCountOf(serviceItemKey(kind, id)) > 0 && runs.runSelection(kind, id),
    [bulkCountOf, runs]
  );

  return { remove, bulkOf, runSelection };
}
