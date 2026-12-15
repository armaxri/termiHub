/**
 * Scroll a connection-tree row into view (#5706), shared by the sidebar's
 * follow-the-active-tab behaviour and the import result's "Show" (#6812).
 * Store-safe: it reaches the rendered tree through the DOM only.
 */

/** Find a rendered element by its exact `data-testid`, without CSS escaping. */
function findByTestId(prefix: string, testId: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}"]`)).find(
    (el) => el.getAttribute("data-testid") === testId
  );
}

/**
 * Scroll the sidebar row of `connectionId` into view. A connection inside a
 * collapsed folder has no row (#5706): then the deepest *rendered* folder of
 * `ancestorFolderIds` (ordered root → parent) is scrolled into view instead —
 * that is the collapsed folder carrying the "contains the active connection"
 * marker. Deferred to the next frame so the row exists after the selection
 * re-render.
 */
export function revealConnectionRow(
  connectionId: string,
  ancestorFolderIds: readonly string[] = []
): void {
  const run = () => {
    let row = findByTestId("connection-item-", `connection-item-${connectionId}`);
    for (let i = ancestorFolderIds.length - 1; !row && i >= 0; i--) {
      row = findByTestId("folder-toggle-", `folder-toggle-${ancestorFolderIds[i]}`);
    }
    row?.scrollIntoView?.({ block: "nearest" });
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else run();
}

/**
 * The folder ids enclosing `connectionId`, ordered root → direct parent (#5706).
 * Empty for a root-level or unknown connection. Guards against a malformed
 * parent cycle.
 */
export function connectionAncestorFolderIds(
  connectionId: string | null,
  connections: readonly { id: string; folderId: string | null }[],
  folders: readonly { id: string; parentId: string | null }[]
): string[] {
  if (!connectionId) return [];
  const connection = connections.find((c) => c.id === connectionId);
  if (!connection) return [];
  const parentById = new Map(folders.map((f) => [f.id, f.parentId]));
  const chain: string[] = [];
  let current: string | null = connection.folderId;
  while (current && parentById.has(current) && !chain.includes(current)) {
    chain.unshift(current);
    current = parentById.get(current) ?? null;
  }
  return chain;
}
