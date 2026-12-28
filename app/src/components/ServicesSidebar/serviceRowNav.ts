import type { ServiceRowRuns } from "@/components/ServiceListItem/serviceRowRun";
import type { FolderTreeKeyNode } from "@/hooks/folderTreeKeys";
import { serviceItemKey } from "@/store/savedRows";
import { t } from "@/i18n/catalog";
import type { ServiceKind } from "@/utils/serviceModel";
import { serviceRowKey, type ServiceRow } from "@/utils/serviceRows";
import { GROUP_LABEL } from "./useServiceEntries";

/** A row as the shared folder keys see it (#9278). */
export function folderKeyNode(row: ServiceRow): FolderTreeKeyNode {
  if (row.type === "folder") {
    const { folder, depth, isExpanded, hasChildren, parentId } = row;
    return { id: folder.id, kind: "folder", depth, isExpanded, hasChildren, parentId };
  }
  const service = row.type === "service";
  return {
    id: serviceRowKey(row),
    kind: "item",
    depth: service ? (row.depth ?? 0) : 0,
    isExpanded: false,
    hasChildren: false,
    parentId: service ? (row.folderId ?? null) : null,
  };
}

export function rowLabel(row: ServiceRow): string {
  switch (row.type) {
    case "group":
      return t(GROUP_LABEL[row.kind]);
    case "agent":
      return row.name;
    case "folder":
      return row.folder.name;
    case "service":
      return row.entry.model.name;
  }
}

/**
 * Space on a row of a multi-selection (#9818): `run` runs the selection and
 * says whether it did; `has` says whether the row is in one.
 */
export interface ServiceSelectionRun {
  run: (kind: ServiceKind, id: string) => boolean;
  has: (key: string) => boolean;
}

/**
 * Space on a service row (#9580): the list's shared `onRun` / `canRun`, over
 * the run controls the rows register in `runs`. On a row of a multi-selection
 * it runs the selection first (#9818). Other rows have none.
 */
export function serviceRunActions(
  runs: ServiceRowRuns,
  selection?: ServiceSelectionRun
): {
  onRun: (row: ServiceRow) => void;
  canRun: (row: ServiceRow) => boolean;
} {
  const keyOf = (row: ServiceRow) =>
    row.type === "service" ? serviceItemKey(row.entry.model.kind, row.entry.model.id) : null;
  return {
    onRun: (row) => {
      const key = keyOf(row);
      if (!key || row.type !== "service") return;
      if (selection?.run(row.entry.model.kind, row.entry.model.id)) return;
      runs.run(key);
    },
    canRun: (row) => {
      const key = keyOf(row);
      return key !== null && (runs.has(key) || selection?.has(key) === true);
    },
  };
}
