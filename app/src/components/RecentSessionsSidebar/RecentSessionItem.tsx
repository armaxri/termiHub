import { Pin, PinOff, Play, Save, Copy, SplitSquareHorizontal } from "lucide-react";
import { Button, DeleteMenuItem, MenuItem, MenuSeparator, Tooltip } from "@/components/ui";
import { localKeyShortcut } from "@/services/localKeys";
import { TreeListRow, TreeRowMark, type TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import { ConnectionIcon } from "@/utils/connectionIcons";
import { formatRelativeTime } from "@/utils/formatters";
import { sessionTypeBadge } from "@/utils/sessionHistoryTitle";
import type { SessionHistoryEntry } from "@/types/sessionHistory";
import { t, tf } from "@/i18n/catalog";

import { ICON_SIZE } from "@/components/ui/iconSize";

/**
 * The recent-session row's tooltip lines (#5770): the connection type, when
 * it was last used, how often, and whether it is saved as a connection. The
 * row shows only the session's title and a pin marker.
 */
export function recentSessionRowTooltip(entry: SessionHistoryEntry): string[] {
  const out = [
    sessionTypeBadge(entry.connectionType),
    tf("recent.tooltip.lastUsed", {
      when: formatRelativeTime(new Date(entry.lastUsed).toISOString()),
    }),
  ];
  if (entry.useCount > 1) out.push(tf("recent.tooltip.uses", { count: entry.useCount }));
  if (entry.promoted) out.push(t("recent.tooltip.saved"));
  return out;
}

interface RecentSessionItemProps {
  entry: SessionHistoryEntry;
  onConnect: (entry: SessionHistoryEntry) => void;
  onConnectInNewPanel: (entry: SessionHistoryEntry) => void;
  onTogglePin: (entry: SessionHistoryEntry) => void;
  onSaveAsConnection: (entry: SessionHistoryEntry) => void;
  onCopyString: (entry: SessionHistoryEntry) => void;
  onRemove: (entry: SessionHistoryEntry) => void;
  /** The names of the rows beside it, for the shared name cut (#6461). */
  siblingNames?: readonly string[];
  /** The list's roving props for the row (ref included); a lone focusable row without. */
  rowProps?: TreeListRowRoving;
}

/**
 * A single recorded-session row on the shared tree row (#8147): its
 * connection-type icon, its `user@host` title on one line and a pin mark when
 * it is pinned; the type, last use and use count are its tooltip (#5770).
 * Connect is the row's one hover action, the Connections ▷; everything else is
 * in the one row menu (#7908), opened by right-click, "…" and Shift+F10.
 * Double-click and Enter connect.
 */
export function RecentSessionItem({
  entry,
  onConnect,
  onConnectInNewPanel,
  onTogglePin,
  onSaveAsConnection,
  onCopyString,
  onRemove,
  siblingNames,
  rowProps,
}: RecentSessionItemProps) {
  const key = entry.dedupKey;
  const menu = (
    <>
      <MenuItem
        icon={<Play size={ICON_SIZE.sm} />}
        shortcut={localKeyShortcut("listRow", "activate")}
        onSelect={() => onConnect(entry)}
        data-testid={`recent-session-menu-connect-${key}`}
      >
        Connect
      </MenuItem>
      <MenuItem
        icon={<SplitSquareHorizontal size={ICON_SIZE.sm} />}
        onSelect={() => onConnectInNewPanel(entry)}
        data-testid={`recent-session-menu-connect-new-panel-${key}`}
      >
        Connect in new panel
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        icon={entry.pinned ? <PinOff size={ICON_SIZE.sm} /> : <Pin size={ICON_SIZE.sm} />}
        onSelect={() => onTogglePin(entry)}
        data-testid={`recent-session-menu-pin-${key}`}
      >
        {entry.pinned ? "Unpin" : "Pin to top"}
      </MenuItem>
      <MenuItem
        icon={<Save size={ICON_SIZE.sm} />}
        onSelect={() => onSaveAsConnection(entry)}
        data-testid={`recent-session-menu-save-${key}`}
      >
        Save as connection…
      </MenuItem>
      <MenuItem
        icon={<Copy size={ICON_SIZE.sm} />}
        onSelect={() => onCopyString(entry)}
        data-testid={`recent-session-menu-copy-${key}`}
      >
        Copy connection string
      </MenuItem>
      <DeleteMenuItem
        kind="historyEntry"
        onSelect={() => onRemove(entry)}
        testId={`recent-session-menu-remove-${key}`}
      />
    </>
  );

  // The row's one hover action, the Connections ▷ (#8147).
  const connect = (
    <Tooltip content="Connect" side="top">
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        className={`connection-tree__connect ${rowActionsClassName()}`}
        aria-label={`Connect to ${entry.title}`}
        // Pointer-only, as a connection's: Enter and the menu's Connect reach it.
        aria-hidden="true"
        tabIndex={-1}
        data-testid={`recent-session-connect-${key}`}
        icon={<Play size={ROW_ACTION_ICON_SIZE} />}
        onClick={(e) => {
          e.stopPropagation();
          onConnect(entry);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      />
    </Tooltip>
  );

  const pinned = t("recent.marker.pinned");
  return (
    <TreeListRow
      menu={menu}
      name={entry.title}
      siblingNames={siblingNames}
      icon={<ConnectionIcon config={entry.config} size={ICON_SIZE.md} />}
      mark={
        entry.pinned ? (
          <TreeRowMark text={pinned} testId={`recent-session-meta-${key}`}>
            <Pin size={ICON_SIZE.xs} aria-hidden="true" />
          </TreeRowMark>
        ) : null
      }
      action={connect}
      details={[...(entry.pinned ? [pinned] : []), ...recentSessionRowTooltip(entry)]}
      ariaLabel={entry.pinned ? `${entry.title}, ${pinned}` : entry.title}
      rowProps={rowProps}
      indentPx={treeRowPaddingLeft(0)}
      onDoubleClick={() => onConnect(entry)}
      testId={`recent-session-${key}`}
      nameTestId={`recent-session-name-${key}`}
      moreTestId={`recent-session-more-${key}`}
    />
  );
}
