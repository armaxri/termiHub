import { ListFolderNode } from "@/components/Sidebar/ListFolderNode";
import type { FlatRovingItemProps } from "@/hooks/useFlatRovingNav";
import type { FolderMoveActions } from "@/components/Sidebar/FolderMoveMenuItems";
import type { FolderRenameActions } from "@/hooks/useFolderRename";
import type { ListFolder } from "@/types/generated/ListFolder";
import { t } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { FolderRow } from "@/utils/serviceRows";
import {
  SERVICE_FOLDER_DRAG_TYPE,
  SERVICE_FOLDER_DROP_TYPE,
  serviceFolderCountLabel,
  serviceFolderDndId,
} from "./useServiceFolders";
import { SERVICE_REORDER_TYPE } from "./useServiceTree";
import type { NewServiceEntry } from "./newServiceEntries";
import { NewEntryLabel } from "./NewEntryLabel";

/** Props of {@link ServiceFolderNode}. */
export interface ServiceFolderNodeProps {
  row: FolderRow;
  /** The search, for the name's match highlight. */
  query: string;
  /** The names beside it, for its label's cut. */
  siblingNames?: readonly string[];
  /** Roving-tabindex props of the row (ref included). */
  rowProps: FlatRovingItemProps<HTMLElement>;
  rename: FolderRenameActions<ListFolder>;
  moves: FolderMoveActions;
  /** The new-folder input shows in this folder. */
  creating: boolean;
  /** Show the new-folder input in this folder, or nowhere (`undefined`). */
  setCreatingIn: (parentId: string | undefined) => void;
  /** Create a folder named `name` in this folder. */
  onCreate: (name: string) => void;
  onToggle: (subtree?: boolean) => void;
  onSortByName: () => void;
  onDelete: () => void;
  /** The kinds of its group, as the toolbar's New ▾ lists them: its New ▸ (#9823). */
  newEntries: readonly NewServiceEntry[];
  /** Why its group's services cannot be made now (a locked store, #9368), or `null`. */
  newOffReason: string | null;
}

/**
 * A folder of a Services group (#9278): the shared `ListFolderNode`, with its
 * group's New ▸ (#9823). Dropped on, it takes its group's services and
 * folders; dragged, it nests in another.
 */
export function ServiceFolderNode({ newEntries, newOffReason, ...props }: ServiceFolderNodeProps) {
  const { kind, folder } = props.row;
  return (
    <ListFolderNode
      {...props}
      group={kind}
      newItem={{
        label: t(kind === "tunnel" ? "service.folder.new.tunnel" : "service.folder.new.fileServer"),
        testId: `context-folder-new-${kind === "tunnel" ? "tunnel" : "file-server"}`,
        choices: newEntries.map((entry) => ({
          id: entry.id,
          label: <NewEntryLabel entry={entry} />,
          icon: <entry.icon size={ICON_SIZE.sm} />,
          onSelect: () => entry.openIn(folder.id),
          disabledReason: newOffReason,
          testId: `context-folder-new-${entry.id}`,
        })),
      }}
      dnd={{
        dndId: serviceFolderDndId(kind, folder.id),
        dropType: SERVICE_FOLDER_DROP_TYPE,
        dragType: SERVICE_FOLDER_DRAG_TYPE,
        itemDragType: SERVICE_REORDER_TYPE[kind],
      }}
      countLabel={serviceFolderCountLabel(kind)}
      things={kind === "tunnel" ? "tunnels" : "file servers"}
      testIdPrefix="service-folder"
      className="services-sidebar__folder"
    />
  );
}
