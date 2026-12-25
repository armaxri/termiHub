/**
 * A tab group that moves to another window as a whole keeps its name, color
 * and split layout there (#8697).
 *
 * The source describes the group once ({@link describeMovedGroup}) and every
 * record of the move carries that description. The destination places each
 * hydrated tab in the group the move built ({@link placeInMovedGroup}),
 * creating it with the first record. The layout grows as the tabs arrive: a
 * panel appears once one of its tabs did, so tabs that stayed behind leave no
 * empty panel.
 *
 * Duplicate names: the app has no rule against two groups with the same name
 * (`addTabGroup` and `renameTabGroup` allow it), so a moved group keeps its
 * name even when the destination already has a group called that.
 */
import type { PanelNode, TabGroup, TerminalTab } from "@/types/terminal";
import type { HandoffGroup, HandoffGroupPanel, HandoffTab } from "@/types/window";
import { newId } from "@/services/transport/ids";
import {
  countTabsInTree,
  findLeaf,
  generatePanelId,
  getAllLeaves,
  normalizeSizes,
} from "@/utils/panelTree";
import { generateGroupId } from "./layoutHelpers";

/** A new group-move key: shared by a move's records and by its Retry. */
export function newGroupMoveKey(): string {
  return newId("groupmove");
}

/** Describe `group`, whose tree is `root`, for a move to another window. */
export function describeMovedGroup(
  group: Pick<TabGroup, "name" | "color">,
  root: PanelNode,
  activePanelId: string | null,
  key: string
): HandoffGroup {
  const toPanel = (node: PanelNode): HandoffGroupPanel =>
    node.type === "leaf"
      ? {
          type: "leaf",
          tabIds: node.tabs.map((t) => t.id),
          activeTabId: node.activeTabId,
          ...(node.id === activePanelId ? { active: true } : {}),
        }
      : {
          type: "split",
          direction: node.direction,
          children: node.children.map(toPanel),
          ...(node.sizes ? { sizes: [...node.sizes] } : {}),
        };
  return {
    key,
    name: group.name,
    ...(group.color ? { color: group.color } : {}),
    layout: toPanel(root),
  };
}

/** What the destination built for one group move. */
interface MovedGroupEntry {
  groupId: string;
  /** The panel id minted for each layout node, in pre-order. */
  nodeIds: string[];
  /** The source tab id of each tab hydrated into the group, by its new id. */
  sourceOf: Map<string, string>;
}

/** The most recent group moves this window took, by key; bounded. */
const movedGroups = new Map<string, MovedGroupEntry>();
const MAX_REMEMBERED_MOVES = 16;

function remember(key: string, entry: MovedGroupEntry): void {
  movedGroups.delete(key);
  movedGroups.set(key, entry);
  while (movedGroups.size > MAX_REMEMBERED_MOVES) {
    const oldest = movedGroups.keys().next().value;
    if (oldest === undefined) break;
    movedGroups.delete(oldest);
  }
}

/** The number of nodes of `node`, itself included. */
function nodeCount(node: HandoffGroupPanel): number {
  return node.type === "leaf" ? 1 : 1 + node.children.reduce((n, c) => n + nodeCount(c), 0);
}

/** The leaves of `node` with their pre-order node index. */
function layoutLeaves(
  node: HandoffGroupPanel
): { leaf: Extract<HandoffGroupPanel, { type: "leaf" }>; index: number }[] {
  const out: { leaf: Extract<HandoffGroupPanel, { type: "leaf" }>; index: number }[] = [];
  let index = 0;
  const walk = (n: HandoffGroupPanel): void => {
    const at = index;
    index += 1;
    if (n.type === "leaf") out.push({ leaf: n, index: at });
    else n.children.forEach(walk);
  };
  walk(node);
  return out;
}

/** The layout fields a hand-off placement reads and writes. */
export interface HandoffLayout {
  tabGroups: TabGroup[];
  activeTabGroupId: string;
  rootPanel: PanelNode;
  activePanelId: string | null;
}

/** Where a moved-group tab went: the new layout and the tab as placed. */
export interface MovedGroupPlacement extends HandoffLayout {
  tab: TerminalTab;
}

/**
 * Place the hydrated `tab`, from the hand-off tab `h`, in the group the
 * whole-group move `desc` built in this window, creating the
 * group first. The group becomes the shown one. When the window holds a
 * single empty group (a window the move just opened), the moved group
 * replaces it.
 */
export function placeInMovedGroup(
  state: HandoffLayout,
  desc: HandoffGroup,
  h: HandoffTab,
  tab: TerminalTab
): MovedGroupPlacement {
  const leaves = layoutLeaves(desc.layout);
  let entry = movedGroups.get(desc.key);
  let group = entry ? state.tabGroups.find((g) => g.id === entry?.groupId) : undefined;
  if (!entry || !group || entry.nodeIds.length !== nodeCount(desc.layout)) {
    entry = {
      groupId: generateGroupId(),
      nodeIds: Array.from({ length: nodeCount(desc.layout) }, () => generatePanelId()),
      sourceOf: new Map(),
    };
    group = undefined;
  }
  remember(desc.key, entry);
  const sourceTabId = h.sourceTabId ?? "";
  entry.sourceOf.set(tab.id, sourceTabId);

  const isShown = group !== undefined && group.id === state.activeTabGroupId;
  const currentRoot: PanelNode | null = group
    ? isShown
      ? state.rootPanel
      : group.rootPanel
    : null;
  const currentLeaves = currentRoot ? getAllLeaves(currentRoot) : [];

  const target =
    leaves.find(({ leaf }) => leaf.tabIds.includes(sourceTabId)) ??
    leaves.find(({ leaf }) => leaf.active) ??
    leaves[0];
  const targetId = entry.nodeIds[target.index];

  let rootPanel: PanelNode;
  let placed: TerminalTab;
  const known = new Set(entry.nodeIds);
  if (currentRoot && currentLeaves.some((l) => !known.has(l.id))) {
    // The group's panels changed since the move began (rare: the user split
    // it between two records). Keep that tree and add the tab to a panel.
    const into = findLeaf(currentRoot, targetId) ?? currentLeaves[0];
    placed = { ...tab, panelId: into.id, isActive: true };
    rootPanel = replaceLeaf(currentRoot, {
      ...into,
      tabs: [...into.tabs.map((t) => ({ ...t, isActive: false })), placed],
      activeTabId: placed.id,
    });
  } else {
    placed = { ...tab, panelId: targetId, isActive: true };
    rootPanel = buildLayout(desc.layout, entry, currentLeaves, targetId, placed) ?? {
      type: "leaf",
      id: targetId,
      tabs: [placed],
      activeTabId: placed.id,
    };
  }

  const builtLeafIds = new Set(getAllLeaves(rootPanel).map((l) => l.id));
  // The panel the group had focused, once it exists here; until then the
  // panel that just took a tab.
  const focused = leaves.find(
    ({ leaf, index }) => leaf.active && builtLeafIds.has(entry.nodeIds[index])
  );
  const activePanelId = focused ? entry.nodeIds[focused.index] : placed.panelId;

  // A group this move already built keeps what it is called now (a rename
  // between two records sticks); a new one takes the source's name and color.
  const identity = group ?? desc;
  const movedGroup: TabGroup = {
    id: entry.groupId,
    name: identity.name,
    ...(identity.color ? { color: identity.color } : {}),
    rootPanel,
    activePanelId,
  };
  // The shown group's live tree is `rootPanel`; save it before switching.
  const saved = state.tabGroups.map((g) =>
    g.id === state.activeTabGroupId
      ? { ...g, rootPanel: state.rootPanel, activePanelId: state.activePanelId }
      : g
  );
  let tabGroups: TabGroup[];
  if (group) {
    tabGroups = saved.map((g) => (g.id === movedGroup.id ? movedGroup : g));
  } else if (saved.length === 1 && countTabsInTree(saved[0].rootPanel) === 0) {
    tabGroups = [movedGroup];
  } else {
    tabGroups = [...saved, movedGroup];
  }
  return {
    tabGroups,
    activeTabGroupId: movedGroup.id,
    rootPanel,
    activePanelId,
    tab: placed,
  };
}

/** `root` with the leaf of `leaf.id` swapped for `leaf`. */
function replaceLeaf(root: PanelNode, leaf: Extract<PanelNode, { type: "leaf" }>): PanelNode {
  if (root.type === "leaf") return root.id === leaf.id ? leaf : root;
  return { ...root, children: root.children.map((c) => replaceLeaf(c, leaf)) };
}

/**
 * The group's tree from its layout: each panel holds the tabs that already
 * arrived, plus `placed` in the panel `targetId`. A panel no tab reached yet is
 * left out, and a split left with one child gives way to it.
 */
function buildLayout(
  layout: HandoffGroupPanel,
  entry: MovedGroupEntry,
  currentLeaves: readonly Extract<PanelNode, { type: "leaf" }>[],
  targetId: string,
  placed: TerminalTab
): PanelNode | null {
  let index = 0;
  const build = (node: HandoffGroupPanel): PanelNode | null => {
    const id = entry.nodeIds[index];
    index += 1;
    if (node.type === "leaf") {
      const before = currentLeaves.find((l) => l.id === id);
      const arrived = before?.tabs ?? [];
      const tabs = id === targetId ? [...arrived, placed] : [...arrived];
      if (tabs.length === 0) return null;
      // Tabs arrive session tabs first; show them in the source's strip order.
      const order = (t: TerminalTab): number => {
        const at = node.tabIds.indexOf(entry.sourceOf.get(t.id) ?? "");
        return at < 0 ? Number.MAX_SAFE_INTEGER : at;
      };
      const sorted = [...tabs].sort((a, b) => order(a) - order(b));
      const shown =
        sorted.find(
          (t) => node.activeTabId !== null && entry.sourceOf.get(t.id) === node.activeTabId
        ) ??
        (id === targetId ? placed : sorted.find((t) => t.id === before?.activeTabId)) ??
        sorted[0];
      return {
        type: "leaf",
        id,
        tabs: sorted.map((t) => ({ ...t, panelId: id, isActive: t.id === shown.id })),
        activeTabId: shown.id,
      };
    }
    const children: PanelNode[] = [];
    const sizes: number[] = [];
    node.children.forEach((child, i) => {
      const built = build(child);
      if (!built) return;
      children.push(built);
      sizes.push(node.sizes?.[i] ?? 100 / node.children.length);
    });
    if (children.length === 0) return null;
    if (children.length === 1) return children[0];
    return {
      type: "split",
      id,
      direction: node.direction,
      children,
      ...(node.sizes ? { sizes: normalizeSizes(sizes) } : {}),
    };
  };
  return build(layout);
}
