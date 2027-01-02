import { useEffect, useRef, useState } from "react";
import { connectionAncestorFolderIds } from "@/utils/revealConnectionRow";
import { agentGroupId, type ServiceEntry, type ServiceRow } from "@/utils/serviceRows";
import { subscribeServiceReveal } from "./showService";
import type { ServiceFolders } from "./useServiceFolders";

/** What {@link useServiceReveal} needs of the Services list. */
interface ServiceRevealOptions {
  entries: readonly ServiceEntry[];
  rows: readonly ServiceRow[];
  /** The groups and agent sections closed now. */
  closed: ReadonlySet<string>;
  toggleGroup: (id: string) => void;
  folderTree: ServiceFolders;
  /** Clear the search and the "Show only" chip. */
  clearFilters: () => void;
  /** Focus the row at an index of the list. */
  focusRow: (index: number) => void;
}

/**
 * The Services list's side of `showService` (#10148): on a request it clears
 * the search and the chip, opens the service's group, agent section and
 * folders, and focuses its row once it renders, scrolled into view.
 */
export function useServiceReveal({
  entries,
  rows,
  closed,
  toggleGroup,
  folderTree,
  clearFilters,
  focusRow,
}: ServiceRevealOptions): void {
  const [revealId, setRevealId] = useState<string | null>(null);
  const clearRef = useRef(clearFilters);
  clearRef.current = clearFilters;
  useEffect(
    () =>
      subscribeServiceReveal((id) => {
        clearRef.current();
        setRevealId(id);
      }),
    []
  );

  // Open what holds the row: each step only while it is closed, so a render
  // before the store caught up does not close it again.
  useEffect(() => {
    if (revealId === null) return;
    const entry = entries.find(({ model }) => model.id === revealId);
    if (!entry) {
      setRevealId(null);
      return;
    }
    const { kind, where } = entry.model;
    if (closed.has(kind)) toggleGroup(kind);
    const agentSection = where.agentId === undefined ? undefined : agentGroupId(where.agentId);
    if (agentSection !== undefined && closed.has(agentSection)) toggleGroup(agentSection);
    const folders = folderTree.folders[kind];
    const chain = connectionAncestorFolderIds(
      revealId,
      [{ id: revealId, folderId: entry.folderId ?? null }],
      folders
    );
    const shut = chain.filter((id) => folders.find((f) => f.id === id)?.isExpanded === false);
    if (shut.length > 0) folderTree.actions[kind].setExpanded(shut, true);
  }, [revealId, entries, closed, toggleGroup, folderTree]);

  // Focus the row once it renders.
  useEffect(() => {
    if (revealId === null) return;
    const index = rows.findIndex(
      (row) => row.type === "service" && row.entry.model.id === revealId
    );
    if (index < 0) return;
    setRevealId(null);
    focusRow(index);
    (document.activeElement as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
  }, [revealId, rows, focusRow]);
}
