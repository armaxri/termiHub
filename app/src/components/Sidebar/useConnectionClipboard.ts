/**
 * Duplicate, Copy and Paste of saved connections in the Connections tree
 * (#6841): the menu items, Ctrl/Cmd+D, Ctrl/Cmd+C and Ctrl/Cmd+V.
 *
 * Every action works on the row's bulk targets (#6838): the visible part of
 * the selection when the row is in a multi-selection, else the row alone.
 * Copies appear right after their originals (or in the paste folder) and are
 * then selected, scrolled into view and focused, so the user can rename one
 * with F2 at once.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { toast } from "@/components/ui";
import {
  connectionAncestorFolderIds,
  revealConnectionRow,
} from "@/hooks/useSidebarFollowsActiveTab";
import { useStableCallback } from "@/hooks/useStableCallback";
import { useAppStore } from "@/store/appStore";
import type { ConnectionFolder, SavedConnection } from "@/types/connection";
import type { VisibleTreeNode } from "@/utils/computeVisibleTreeNodes";

import { connectionClipboardKey, modKeyHint } from "./connectionSelection";

/** Copy / Paste of saved connections in the tree (#6841). */
export interface ConnectionClipboardActions {
  /** Whether copied connections are waiting to be pasted. */
  canPaste: boolean;
  /** Copy the connection, or the multi-selection holding it. */
  copy: (connectionId: string) => void;
  /** Paste duplicates of the copied connections into a folder (`null` = top level). */
  paste: (folderId: string | null) => void;
  /**
   * Call from a menu item before it duplicates or pastes: the menu then keeps
   * focus off its trigger as it closes, so the copies keep the focus.
   */
  claimMenuFocus: () => void;
  /** Pass to the menu content's `onCloseAutoFocus`. */
  onMenuCloseAutoFocus: (event: Event) => void;
}

/** What {@link useConnectionClipboard} needs from the tree. */
export interface ConnectionClipboardOptions {
  connections: readonly SavedConnection[];
  folders: readonly ConnectionFolder[];
  /** The rows an action on `connectionId` acts on (#6838). */
  bulkTargetsFor: (connectionId: string) => string[];
  /** Flat row index by node id, for the rows the tree shows now. */
  nodeIndexById: ReadonlyMap<string, number>;
  /** Select exactly these rows. */
  selectMany: (ids: readonly string[]) => void;
  /** Move focus to the row at this flat index. */
  focusRow: (index: number) => void;
  /** Whether a search filter is active (folders are then force-expanded). */
  filterActive: boolean;
}

/** The tree's duplicate / copy / paste commands. */
export interface ConnectionClipboard {
  /** Duplicate the connection, or the multi-selection holding it. */
  duplicate: (connectionId: string) => void;
  clipboard: ConnectionClipboardActions;
  /** Handle Ctrl/Cmd+D / C / V on a tree row; returns whether the key was one of them. */
  handleKey: (event: React.KeyboardEvent, node: VisibleTreeNode) => boolean;
}

/** "“web01”" for one name, "3 connections" for several. */
function describe(ids: readonly string[], connections: readonly SavedConnection[]): string {
  if (ids.length !== 1) return `${ids.length} connections`;
  return `“${connections.find((c) => c.id === ids[0])?.name ?? "connection"}”`;
}

/** Duplicate / Copy / Paste for the Connections tree (#6841). */
export function useConnectionClipboard(options: ConnectionClipboardOptions): ConnectionClipboard {
  const { connections, folders, bulkTargetsFor, nodeIndexById, selectMany, focusRow } = options;
  const { filterActive } = options;
  const duplicateConnections = useAppStore((s) => s.duplicateConnections);
  const toggleFolder = useAppStore((s) => s.toggleFolder);
  const [copiedIds, setCopiedIds] = useState<readonly string[]>([]);

  // The copies to select and reveal once the tree renders them.
  const revealRef = useRef<string[] | null>(null);
  const [revealRequest, setRevealRequest] = useState(0);
  useEffect(() => {
    const ids = revealRef.current;
    if (!ids) return;
    revealRef.current = null;
    const shown = ids.filter((id) => nodeIndexById.has(id));
    if (shown.length === 0) return;
    selectMany(shown);
    const index = nodeIndexById.get(shown[0]);
    if (index !== undefined) focusRow(index);
    revealConnectionRow(shown[0], connectionAncestorFolderIds(shown[0], connections, folders));
  }, [revealRequest, nodeIndexById, selectMany, focusRow, connections, folders]);

  const revealCopies = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    revealRef.current = ids;
    setRevealRequest((n) => n + 1);
  }, []);

  const duplicate = useCallback(
    (connectionId: string) => {
      void duplicateConnections(bulkTargetsFor(connectionId)).then(revealCopies);
    },
    [duplicateConnections, bulkTargetsFor, revealCopies]
  );

  const copy = useCallback(
    (connectionId: string) => {
      const ids = bulkTargetsFor(connectionId);
      setCopiedIds(ids);
      // toast-policy: no-in-place-surface — the copy is held for a paste and shows nowhere
      toast.info(`Copied ${describe(ids, connections)}`, {
        description: `Paste into a folder with ${modKeyHint("V")} or its menu.`,
        testId: "connection-copy-toast",
      });
    },
    [bulkTargetsFor, connections]
  );

  const paste = useCallback(
    (folderId: string | null) => {
      const known = new Set(connections.map((c) => c.id));
      const ids = copiedIds.filter((id) => known.has(id));
      if (ids.length === 0) return;
      // Open a collapsed target so the copies show (a filter already shows it).
      const target = folders.find((f) => f.id === folderId);
      if (target && !target.isExpanded && !filterActive) toggleFolder(target.id);
      void duplicateConnections(ids, { folderId }).then(revealCopies);
    },
    [
      connections,
      copiedIds,
      folders,
      filterActive,
      toggleFolder,
      duplicateConnections,
      revealCopies,
    ]
  );

  const handleKey = useCallback(
    (event: React.KeyboardEvent, node: VisibleTreeNode): boolean => {
      const key = connectionClipboardKey(event);
      if (!key) return false;
      event.preventDefault();
      event.stopPropagation();
      if (key === "paste") {
        paste(node.kind === "folder" ? node.id : node.parentId);
      } else if (node.kind === "connection") {
        if (key === "duplicate") duplicate(node.id);
        else copy(node.id);
      }
      return true;
    },
    [paste, duplicate, copy]
  );

  // Menu rows are memoised (#6585): they get stable identities, so only a
  // change of `canPaste` hands them a new object.
  const stableCopy = useStableCallback(copy);
  const stablePaste = useStableCallback(paste);
  // A menu hands focus back to its row as it closes, which can land after the
  // copies took it; a menu that started a duplicate keeps it where it is.
  const menuFocusClaimRef = useRef(false);
  const claimMenuFocus = useCallback(() => {
    menuFocusClaimRef.current = true;
  }, []);
  const onMenuCloseAutoFocus = useCallback((event: Event) => {
    if (!menuFocusClaimRef.current) return;
    menuFocusClaimRef.current = false;
    event.preventDefault();
  }, []);

  const canPaste = copiedIds.length > 0;
  const clipboard = useMemo<ConnectionClipboardActions>(
    () => ({
      canPaste,
      copy: stableCopy,
      paste: stablePaste,
      claimMenuFocus,
      onMenuCloseAutoFocus,
    }),
    [canPaste, stableCopy, stablePaste, claimMenuFocus, onMenuCloseAutoFocus]
  );
  return { duplicate, clipboard, handleKey };
}
