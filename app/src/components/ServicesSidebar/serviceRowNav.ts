import type { FolderTreeKeyNode } from "@/hooks/folderTreeKeys";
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
