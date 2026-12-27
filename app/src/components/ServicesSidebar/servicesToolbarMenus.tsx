import { FolderPlus } from "lucide-react";
import { folderTreeMenuEntries } from "@/components/Sidebar/FolderTreeMenu";
import type { ToolbarMenuEntry } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";
import type { ServiceKind } from "@/utils/serviceModel";
import type { newServiceGroups } from "./newServiceEntries";
import { NewEntryLabel } from "./NewEntryLabel";
import type { ServiceFolders } from "./useServiceFolders";

/**
 * The Services toolbar's New ▾ menu: every kind of service, then a folder of
 * each group.
 */
export function serviceNewMenu(
  groups: ReturnType<typeof newServiceGroups>,
  onNewFolder: (kind: ServiceKind) => void
): ToolbarMenuEntry[] {
  return [
    ...groups.flatMap(({ id, label, entries: items }): ToolbarMenuEntry[] => [
      { type: "label", id: `label-${id}`, label },
      ...items.map((entry) => ({
        id: entry.id,
        label: <NewEntryLabel entry={entry} />,
        icon: <entry.icon size={ICON_SIZE.sm} />,
        onSelect: entry.open,
        testId: `service-new-${entry.id}`,
      })),
    ]),
    // A folder of each group (#9278), as every foldered list's New has one.
    { type: "label", id: "label-folder", label: t("service.new.group.folder") },
    ...(["tunnel", "fileServer"] as const).map((kind) => ({
      id: `folder-${kind}`,
      label: t(kind === "tunnel" ? "service.new.folder.tunnel" : "service.new.folder.fileServer"),
      icon: <FolderPlus size={ICON_SIZE.sm} />,
      onSelect: () => onNewFolder(kind),
      // The name field opens once the menu has closed, or its focus return
      // would blur and so cancel it (#5323).
      afterClose: true,
      testId: `service-new-folder-${kind}`,
    })),
  ];
}

/**
 * The Services toolbar's "…" menu: Collapse / Expand all and Sort, as in every
 * foldered list (#9278).
 */
export function serviceMoreMenu(
  folderTree: ServiceFolders,
  clearQuery: () => void
): ToolbarMenuEntry[] {
  return folderTreeMenuEntries({
    testIdPrefix: "services-list",
    hasFolders: folderTree.folders.tunnel.length + folderTree.folders.fileServer.length > 0,
    onCollapseAll: () => {
      clearQuery();
      folderTree.setAllExpanded(false);
    },
    onExpandAll: () => {
      clearQuery();
      folderTree.setAllExpanded(true);
    },
    onSortByName: folderTree.sortTopByName,
  });
}
