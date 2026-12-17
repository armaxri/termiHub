import { File, Folder } from "lucide-react";
import {
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  ROW_CURRENT_CLASS,
} from "@/components/ui";
import { CutName } from "@/components/ui/TruncatedText";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { FileListColumns } from "@/hooks/useFileListView";
import type { PaneSide } from "@/services/paneTransfer";
import type { FileEntry } from "@/types/connection";
import { isHiddenEntry } from "@/utils/fileBrowserNav";
import { formatAbsoluteTime, formatBytes, formatCompactAge } from "@/utils/formatters";
import { usePaneRowDnd } from "./paneDnd";

/** Props for {@link PaneRow}. */
export interface PaneRowProps {
  side: PaneSide;
  entry: FileEntry;
  /** DOM id (the listbox's `aria-activedescendant` points at it). */
  id: string;
  active: boolean;
  selected: boolean;
  dragEntries: FileEntry[];
  columns: FileListColumns;
  /** Offset of the row's virtual slot in the list, in px. */
  top: number;
  onClick: (e: React.MouseEvent) => void;
  /** Right-click: select the row unless it already is (the menu acts on the selection). */
  onContextMenu: () => void;
  onOpen: () => void;
  /** The row's context menu items. */
  menu: React.ReactNode;
}

/**
 * One row of a transfer-view pane (#3558; #6643): icon, name,
 * Modified and Size. It is a drag source, a drop target when it is a folder
 * (highlighted while a drag from the other pane hovers it), and opens the row
 * menu on right-click.
 */
export function PaneRow({
  side,
  entry,
  id,
  active,
  selected,
  dragEntries,
  columns,
  top,
  onClick,
  onContextMenu,
  onOpen,
  menu,
}: PaneRowProps) {
  const dnd = usePaneRowDnd(side, entry, dragEntries);
  const className = [
    "transfer-pane__row",
    active && "transfer-pane__row--active",
    // The focused list's current row takes the shared ring (#7905).
    active && ROW_CURRENT_CLASS,
    selected && "transfer-pane__row--selected",
    dnd.isDragging && "transfer-pane__row--dragging",
    dnd.dropTarget && "transfer-pane__row--drop-target",
  ]
    .filter(Boolean)
    .join(" ");
  // The slot offset sits on a wrapper, never on the row: dnd-kit measures a
  // droppable without its own transform, so a translated folder row would be
  // hit-tested at the top of the list.
  return (
    <div
      className="transfer-pane__virtual-row"
      role="presentation"
      style={{ transform: `translateY(${top}px)` }}
    >
      <ContextMenuRoot>
        <ContextMenuTrigger asChild>
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus -- an aria-activedescendant option: the listbox owns focus and the keys (arrows, Space, Enter, F2, Delete, Shift+F10) */}
          <div
            ref={dnd.setNodeRef}
            {...dnd.dragAttributes}
            {...dnd.listeners}
            id={id}
            role="option"
            aria-selected={selected}
            className={className}
            onClick={onClick}
            onContextMenu={onContextMenu}
            onDoubleClick={entry.isDirectory ? onOpen : undefined}
            data-drop-target={dnd.dropTarget || undefined}
            data-testid={`transfer-pane-${side}-row-${entry.name}`}
          >
            {entry.isDirectory ? (
              <Folder size={ICON_SIZE.sm} className="transfer-pane__icon" aria-hidden="true" />
            ) : (
              <File size={ICON_SIZE.sm} className="transfer-pane__icon" aria-hidden="true" />
            )}
            <span
              className={
                // Hidden (dot) entries are shown by default but dimmed (#7145).
                isHiddenEntry(entry)
                  ? "transfer-pane__name transfer-pane__name--hidden"
                  : "transfer-pane__name"
              }
            >
              <CutName text={entry.name} tooltip />
            </span>
            {columns.modified && (
              <span
                className="transfer-pane__cell transfer-pane__modified"
                title={formatAbsoluteTime(entry.modified) || undefined}
              >
                {formatCompactAge(entry.modified)}
              </span>
            )}
            {columns.size && (
              <span className="transfer-pane__cell transfer-pane__size">
                {entry.isDirectory ? "" : formatBytes(entry.size)}
              </span>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>{menu}</ContextMenuContent>
      </ContextMenuRoot>
    </div>
  );
}
