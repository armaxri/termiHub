/**
 * The agent tree's shared model: the roving-nav props threaded through its
 * rows, its folders and definitions bucketed by parent, and what a filter
 * matched in a definition row.
 */
import type { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import type { AgentTreeFilter } from "@/utils/agentTreeSearch";
import { findMatchRange } from "@/utils/connectionSearch";
import { sortAgentTreeEntries } from "@/utils/agentTreeOrder";
import type { MatchRange } from "@/utils/textHighlight";

/** The drop type of an agent folder row: what is dropped there goes in. */
export const AGENT_FOLDER_DROP_TYPE = "agent-folder";
/** The drag type of an agent folder row (#7986). */
export const AGENT_FOLDER_DRAG_TYPE = "agent-folder-drag";
/** The drop type of an agent's own space: what is dropped there goes to its top level. */
export const AGENT_ROOT_DROP_TYPE = "agent-root";

/** The drag-context id of an agent folder row: folder ids are only unique per agent. */
export function agentFolderDndId(agentId: string, folderId: string): string {
  return `agent-folder:${agentId}:${folderId}`;
}

/**
 * Shared roving-tabindex / filter plumbing threaded through the agent tree so
 * every row participates in keyboard navigation and search filtering (#1379),
 * mirroring the Connections tree. Roving focus + type-ahead are driven by the
 * shared {@link useRovingListNav} hook over the flattened visible node list.
 */
export interface AgentTreeNavProps {
  /** Active search filter, or `null` when no query is entered. */
  filter: AgentTreeFilter | null;
  /**
   * The normalized query whose match each row highlights (#6848); empty for
   * none. Set even when `filter` is not (a name-matched agent shows its whole
   * tree), so matching rows inside it still show why they match.
   */
  highlightQuery: string;
  /** Roving-tabindex active index into the flattened visible node list. */
  activeIndex: number;
  /** Flattened-list index of a node by id (`-1` when not currently visible). */
  getNodeIndex: (id: string) => number;
  /** Stable per-index ref callback wiring a row into the roving-nav hook. */
  getRowRef: (index: number) => (el: HTMLButtonElement | null) => void;
  /** Keyboard handler for a tree row, keyed by its node id. */
  onTreeKeyDown: (event: React.KeyboardEvent, nodeId: string) => void;
  /** Sync the roving active index when a row gains DOM focus. */
  onRowFocus: (index: number) => void;
  /**
   * Toggle a folder's expansion (suppressed while a filter is active); with
   * `subtree` (Alt+click) every folder below it is set the same way.
   */
  onToggleFolder: (folderId: string, subtree?: boolean) => void;
}

/** Roving-nav props needed by a leaf (definition) row. */
export interface AgentItemNavProps extends Pick<
  AgentTreeNavProps,
  "getRowRef" | "onTreeKeyDown" | "onRowFocus"
> {
  /** The row's index in the flattened visible node list. */
  rowIndex: number;
  /** Whether the row is the roving-tabindex stop (`tabIndex` 0). */
  tabStop: boolean;
}

/**
 * An agent's folders and definitions bucketed by parent folder (#6623), built
 * once per change of the lists, so a folder finds its children by lookup
 * instead of filtering all of the agent's items on every render. Key `null` =
 * the agent's root.
 */
export interface AgentTreeBuckets {
  foldersByParent: ReadonlyMap<string | null, AgentFolderInfo[]>;
  definitionsByFolder: ReadonlyMap<string | null, AgentDefinitionInfo[]>;
}

export const NO_AGENT_FOLDERS: AgentFolderInfo[] = [];
export const NO_AGENT_DEFINITIONS: AgentDefinitionInfo[] = [];

function pushToBucket<T>(map: Map<string | null, T[]>, key: string | null, item: T): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(item);
  else map.set(key, [item]);
}

/**
 * Buckets an agent's folders and definitions by their parent folder (#6623).
 * Each bucket is in the tree's stable name order (#7496), whatever order the
 * lists arrive in, so a refresh never reshuffles the rows.
 */
export function bucketAgentTree(
  folders: AgentFolderInfo[],
  definitions: AgentDefinitionInfo[]
): AgentTreeBuckets {
  const foldersByParent = new Map<string | null, AgentFolderInfo[]>();
  for (const folder of sortAgentTreeEntries(folders)) {
    pushToBucket(foldersByParent, folder.parentId ?? null, folder);
  }
  const definitionsByFolder = new Map<string | null, AgentDefinitionInfo[]>();
  for (const def of sortAgentTreeEntries(definitions)) {
    pushToBucket(definitionsByFolder, def.folderId ?? null, def);
  }
  return { foldersByParent, definitionsByFolder };
}

/**
 * What a filter matched in an agent definition's row (#6848): its name, or
 * else its description, like a saved row (#6840). Empty query: nothing.
 */
export function agentDefinitionHighlight(
  definition: AgentDefinitionInfo,
  query: string
): { name: MatchRange | null; description: MatchRange | null } {
  const name = query ? findMatchRange(definition.name, query) : null;
  const description =
    !name && query && definition.description ? findMatchRange(definition.description, query) : null;
  return { name, description };
}

/**
 * Whether a drag is an agent's: the agent row, or a saved connection or folder
 * of it. The connection tree's targets ignore it.
 */
export function isAgentDragType(type: string | null): boolean {
  return type === "agent" || type === "agent-connection" || type === AGENT_FOLDER_DRAG_TYPE;
}
