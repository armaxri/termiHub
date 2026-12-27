import type { ServiceRowRuns } from "@/components/ServiceListItem/serviceRowRun";
import type { FolderTreeKeyNode } from "@/hooks/folderTreeKeys";
import { serviceItemKey } from "@/store/savedRows";
import { t } from "@/i18n/catalog";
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
 * Space on a service row (#9580): the list's shared `onRun` / `canRun`, over
 * the run controls the rows register in `runs`. Other rows have none.
 */
export function serviceRunActions(runs: ServiceRowRuns): {
  onRun: (row: ServiceRow) => void;
  canRun: (row: ServiceRow) => boolean;
} {
  const keyOf = (row: ServiceRow) =>
    row.type === "service" ? serviceItemKey(row.entry.model.kind, row.entry.model.id) : null;
  return {
    onRun: (row) => {
      const key = keyOf(row);
      if (key) runs.run(key);
    },
    canRun: (row) => {
      const key = keyOf(row);
      return key !== null && runs.has(key);
    },
  };
}
