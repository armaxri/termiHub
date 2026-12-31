import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DndContext, DragOverlay, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { SquareSplitHorizontal, SquareSplitVertical, RotateCcw } from "lucide-react";
import { Button, NumberInput, Tooltip, toast } from "@/components/ui";
import { DND_KEYBOARD_ROUTE, useDndSetup } from "@/components/ui/dndSetup";
import { DRAG_OVERLAY_CLASS } from "@/components/ui/dragOverlay";
import "@/components/ui/row.css";
import { announceReorder } from "@/hooks/useListReorder";
import { announce } from "@/services/announcer";
import { showUndoToast } from "@/utils/undoableDelete";
import { WorkspaceLayoutNode, WorkspaceSplitNode, WorkspaceTabDef } from "@/types/workspace";
import {
  getWorkspaceLeaves,
  splitWorkspaceLeaf,
  addTabToLeaf,
  removeTabFromLeaf,
  removeWorkspaceLeaf,
  addLeafToSplit,
  wrapSplitInNewDirection,
  updateSplitSizes,
} from "@/utils/workspaceLayout";
import { ConnectionPicker } from "./ConnectionPicker";
import { isImeComposing } from "@/utils/imeComposition";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { useHeldTabs } from "./LayoutTabRow";
import { LayoutLeafPanel } from "./LayoutLeafPanel";
import {
  keyMoveTarget,
  moveTabInLayout,
  replaceTabConnection,
  type LayoutTabSlot,
} from "@/utils/workspaceLayoutArrange";
import { layoutTabCollision, layoutTabDrop } from "./layoutTabDrag";

/**
 * The pointer distance before a press on a tab's handle becomes a drag. One
 * object for every render: dnd-kit memoises a sensor on its options' identity.
 */
const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 8 } };

/** Where `tab` (by identity) stands in `layout`, or `null`. */
function slotOfTab(layout: WorkspaceLayoutNode, tab: WorkspaceTabDef): LayoutTabSlot | null {
  const leaves = getWorkspaceLeaves(layout);
  for (let leaf = 0; leaf < leaves.length; leaf++) {
    const index = leaves[leaf].tabs.indexOf(tab);
    if (index !== -1) return { leaf, tab: index };
  }
  return null;
}
/**
 * Build a map from leaf node reference to its depth-first index.
 * This is computed once per layout change and passed through the tree,
 * avoiding mutable counters that break under React StrictMode double-renders.
 */
function buildLeafIndexMap(node: WorkspaceLayoutNode): Map<WorkspaceLayoutNode, number> {
  const map = new Map<WorkspaceLayoutNode, number>();
  const leaves = getWorkspaceLeaves(node);
  leaves.forEach((leaf, idx) => map.set(leaf, idx));
  return map;
}

interface LayoutDesignerProps {
  layout: WorkspaceLayoutNode;
  onChange: (layout: WorkspaceLayoutNode) => void;
}

export function LayoutDesigner({ layout, onChange }: LayoutDesignerProps) {
  const [selectedLeaf, setSelectedLeaf] = useState<number>(0);
  const [pickerLeafIdx, setPickerLeafIdx] = useState<number | null>(null);
  // The tab whose deleted connection the picker replaces (#9947).
  const [repickSlot, setRepickSlot] = useState<LayoutTabSlot | null>(null);
  // The tab a key move moved: its handle takes focus once it is drawn there.
  const [pendingFocus, setPendingFocus] = useState<LayoutTabSlot | null>(null);
  // The dragged tab's name, for the preview under the pointer.
  const [draggingName, setDraggingName] = useState<string | null>(null);
  const designerRef = useRef<HTMLDivElement>(null);
  const dnd = useDndSetup({
    pointer: POINTER_SENSOR_OPTIONS,
    keyboardRoute: DND_KEYBOARD_ROUTE.moveKeys,
  });
  const leafIndexMap = useMemo(() => buildLeafIndexMap(layout), [layout]);
  const leafCount = leafIndexMap.size;
  const heldTabs = useHeldTabs(layout);

  const handleSplit = useCallback(
    (leafIdx: number, direction: "horizontal" | "vertical") => {
      const { node, newLeafIndex } = splitWorkspaceLeaf(layout, leafIdx, direction);
      onChange(node);
      setSelectedLeaf(newLeafIndex);
    },
    [layout, onChange]
  );

  const handleAddTab = useCallback(
    (leafIdx: number, tab: WorkspaceTabDef) => {
      const result = addTabToLeaf(layout, leafIdx, tab);
      onChange(result);
      setPickerLeafIdx(null);
    },
    [layout, onChange]
  );

  useEffect(() => {
    if (pendingFocus === null) return;
    setPendingFocus(null);
    designerRef.current
      ?.querySelector<HTMLElement>(
        `[data-testid="layout-tab-${pendingFocus.leaf}-${pendingFocus.tab}-grip"]`
      )
      ?.focus();
  }, [pendingFocus]);

  // Move a tab within its panel or to another one (#9947), and say where it went.
  const handleMoveTab = useCallback(
    (from: LayoutTabSlot, to: LayoutTabSlot, name: string, keepFocus: boolean) => {
      const moved = getWorkspaceLeaves(layout)[from.leaf]?.tabs[from.tab];
      const result = moveTabInLayout(layout, from, to);
      if (!moved || result === layout) return;
      onChange(result);
      const landed = slotOfTab(result, moved);
      if (!landed) return;
      setSelectedLeaf(landed.leaf);
      if (keepFocus) setPendingFocus(landed);
      const count = getWorkspaceLeaves(result)[landed.leaf].tabs.length;
      if (landed.leaf === from.leaf) {
        announceReorder(name, landed.tab + 1, count);
      } else {
        announce(
          tf("workspace.layout.movedToPanel", {
            name,
            panel: landed.leaf + 1,
            position: landed.tab + 1,
            count,
          })
        );
      }
    },
    [layout, onChange]
  );

  const handleKeyMove = useCallback(
    (leafIdx: number, tabIdx: number, delta: -1 | 1, name: string) => {
      const from = { leaf: leafIdx, tab: tabIdx };
      const to = keyMoveTarget(layout, from, delta);
      if (to) handleMoveTab(from, to, name, true);
    },
    [layout, handleMoveTab]
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const title = event.active.data.current?.title;
    setDraggingName(typeof title === "string" ? title : null);
  }, []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setDraggingName(null);
      const active = event.active.data.current;
      const move = layoutTabDrop(layout, active, event.over?.data.current);
      if (!move) return;
      const title = typeof active?.title === "string" ? active.title : "";
      handleMoveTab(move.from, move.to, title, false);
    },
    [layout, handleMoveTab]
  );

  // A picked connection in place of a tab's deleted one (#9947).
  const handleRepick = useCallback(
    (picked: WorkspaceTabDef) => {
      if (repickSlot) onChange(replaceTabConnection(layout, repickSlot, picked));
      setRepickSlot(null);
    },
    [layout, repickSlot, onChange]
  );

  const handleRemoveTab = useCallback(
    (leafIdx: number, tabIdx: number) => {
      const result = removeTabFromLeaf(layout, leafIdx, tabIdx);
      onChange(result);
    },
    [layout, onChange]
  );

  // The Undo offer for the last removed panel that held tabs (#6679). It
  // restores the layout from before the removal, so it holds only while the
  // layout is still the one the removal produced: any later edit (or switching
  // to another group) withdraws the offer rather than undoing that edit too.
  const panelUndoRef = useRef<{ toastId: string | number; after: WorkspaceLayoutNode } | null>(
    null
  );
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);
  useEffect(() => {
    const offer = panelUndoRef.current;
    if (offer && offer.after !== layout) {
      toast.dismiss(offer.toastId);
      panelUndoRef.current = null;
    }
  }, [layout]);
  useEffect(
    () => () => {
      if (panelUndoRef.current) toast.dismiss(panelUndoRef.current.toastId);
    },
    []
  );

  const handleRemoveLeaf = useCallback(
    (leafIdx: number) => {
      const result = removeWorkspaceLeaf(layout, leafIdx);
      if (!result) return;
      const removedTabs = getWorkspaceLeaves(layout)[leafIdx]?.tabs.length ?? 0;
      const before = layout;
      if (panelUndoRef.current) toast.dismiss(panelUndoRef.current.toastId);
      panelUndoRef.current = null;
      onChange(result);
      if (selectedLeaf >= getWorkspaceLeaves(result).length) {
        setSelectedLeaf(Math.max(0, getWorkspaceLeaves(result).length - 1));
      }
      // An empty panel goes at once; one with tabs can be brought back.
      if (removedTabs === 0) return;
      const toastId = showUndoToast(
        `Removed panel ${leafIdx + 1} (${removedTabs} ${removedTabs === 1 ? "tab" : "tabs"})`,
        {
          testId: "layout-panel-removed-toast",
          onUndo: () => {
            if (panelUndoRef.current?.toastId !== toastId) return;
            panelUndoRef.current = null;
            onChangeRef.current(before);
            setSelectedLeaf(leafIdx);
          },
        }
      );
      panelUndoRef.current = { toastId, after: result };
    },
    [layout, selectedLeaf, onChange]
  );

  const handleSplitContainer = useCallback(
    (splitNode: WorkspaceSplitNode, direction: "horizontal" | "vertical") => {
      if (splitNode.direction === direction) {
        const result = addLeafToSplit(layout, splitNode);
        onChange(result);
      } else {
        const result = wrapSplitInNewDirection(layout, splitNode, direction);
        onChange(result);
      }
    },
    [layout, onChange]
  );

  const handleUpdateSizes = useCallback(
    (splitNode: WorkspaceSplitNode, sizes: number[] | null) => {
      const result = updateSplitSizes(layout, splitNode, sizes);
      onChange(result);
    },
    [layout, onChange]
  );

  return (
    <div className="layout-designer" data-testid="layout-designer" ref={designerRef}>
      <DndContext
        {...dnd}
        collisionDetection={layoutTabCollision}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setDraggingName(null)}
      >
        <div className="layout-designer__canvas" data-testid="layout-canvas">
          <LayoutNodePreview
            node={layout}
            leafIndexMap={leafIndexMap}
            selectedLeaf={selectedLeaf}
            leafCount={leafCount}
            heldTabs={heldTabs}
            onSelectLeaf={setSelectedLeaf}
            onRemoveTab={handleRemoveTab}
            onRemoveLeaf={handleRemoveLeaf}
            onSplit={handleSplit}
            onAddTab={setPickerLeafIdx}
            onMoveTab={handleKeyMove}
            onPickTab={(leaf, tab) => setRepickSlot({ leaf, tab })}
            onSplitContainer={handleSplitContainer}
            onUpdateSizes={handleUpdateSizes}
          />
        </div>
        <DragOverlay className={DRAG_OVERLAY_CLASS}>
          {draggingName !== null ? (
            <div className="ui-drag-preview" data-testid="layout-tab-drag-preview">
              <span>{draggingName}</span>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {pickerLeafIdx !== null && (
        <ConnectionPicker
          onSelect={(tab) => handleAddTab(pickerLeafIdx, tab)}
          onCancel={() => setPickerLeafIdx(null)}
        />
      )}
      {repickSlot !== null && (
        <ConnectionPicker onSelect={handleRepick} onCancel={() => setRepickSlot(null)} />
      )}
    </div>
  );
}

interface LayoutNodePreviewProps {
  node: WorkspaceLayoutNode;
  leafIndexMap: Map<WorkspaceLayoutNode, number>;
  selectedLeaf: number;
  leafCount: number;
  heldTabs: ReadonlySet<WorkspaceTabDef>;
  onSelectLeaf: (idx: number) => void;
  onRemoveTab: (leafIdx: number, tabIdx: number) => void;
  onRemoveLeaf: (leafIdx: number) => void;
  onSplit: (leafIdx: number, direction: "horizontal" | "vertical") => void;
  onAddTab: (leafIdx: number) => void;
  onMoveTab: (leafIdx: number, tabIdx: number, delta: -1 | 1, name: string) => void;
  onPickTab: (leafIdx: number, tabIdx: number) => void;
  onSplitContainer: (splitNode: WorkspaceSplitNode, direction: "horizontal" | "vertical") => void;
  onUpdateSizes: (splitNode: WorkspaceSplitNode, sizes: number[] | null) => void;
}

function LayoutNodePreview({
  node,
  leafIndexMap,
  selectedLeaf,
  leafCount,
  heldTabs,
  onSelectLeaf,
  onRemoveTab,
  onRemoveLeaf,
  onSplit,
  onAddTab,
  onMoveTab,
  onPickTab,
  onSplitContainer,
  onUpdateSizes,
}: LayoutNodePreviewProps) {
  if (node.type === "leaf") {
    const idx = leafIndexMap.get(node) ?? 0;

    return (
      <LayoutLeafPanel
        node={node}
        idx={idx}
        isSelected={idx === selectedLeaf}
        leafCount={leafCount}
        heldTabs={heldTabs}
        onSelect={() => onSelectLeaf(idx)}
        onRemoveTab={(tabIdx) => onRemoveTab(idx, tabIdx)}
        onMoveTab={(tabIdx, delta, name) => onMoveTab(idx, tabIdx, delta, name)}
        onPickTab={(tabIdx) => onPickTab(idx, tabIdx)}
        onRemove={() => onRemoveLeaf(idx)}
        onSplitH={() => onSplit(idx, "horizontal")}
        onSplitV={() => onSplit(idx, "vertical")}
        onAddTab={() => onAddTab(idx)}
      />
    );
  }

  // Plain words in sentence case, never the axis name (#8544).
  const directionLabel = t(
    node.direction === "horizontal" ? "workspace.layout.sideBySide" : "workspace.layout.stacked"
  );
  const DirectionIcon =
    node.direction === "horizontal" ? SquareSplitHorizontal : SquareSplitVertical;
  const hasSizes = !!node.sizes;

  return (
    <div className="layout-split-container" data-testid={`layout-split-${node.direction}`}>
      <div className="layout-split-container__header">
        <span className="layout-split-container__label">
          <DirectionIcon size={ICON_SIZE.xs} />
          {directionLabel}
        </span>
        <div className="layout-split-container__actions">
          {hasSizes && (
            <Tooltip content="Reset to equal" side="top">
              <Button
                variant="secondary"
                size="xs"
                iconOnly
                icon={<RotateCcw size={ICON_SIZE.xs} />}
                onClick={() => onUpdateSizes(node, null)}
                aria-label="Reset to equal"
                data-testid="layout-size-reset"
              />
            </Tooltip>
          )}
          <Tooltip content="Split right" side="top">
            <Button
              variant="secondary"
              size="xs"
              iconOnly
              icon={<SquareSplitHorizontal size={ICON_SIZE.xs} />}
              onClick={() => onSplitContainer(node, "horizontal")}
              aria-label="Split right"
            />
          </Tooltip>
          <Tooltip content="Split down" side="top">
            <Button
              variant="secondary"
              size="xs"
              iconOnly
              icon={<SquareSplitVertical size={ICON_SIZE.xs} />}
              onClick={() => onSplitContainer(node, "vertical")}
              aria-label="Split down"
            />
          </Tooltip>
        </div>
      </div>
      <div
        className={`layout-split-container__content layout-split-container__content--${node.direction}`}
      >
        {node.children.map((child, i) => {
          const size = node.sizes?.[i] ?? 100 / node.children.length;
          return (
            <div key={i} className="layout-split-container__child" style={{ flex: size }}>
              <SizeBadge
                size={size}
                isCustom={hasSizes}
                splitNode={node}
                childIndex={i}
                onUpdateSizes={onUpdateSizes}
              />
              <LayoutNodePreview
                node={child}
                leafIndexMap={leafIndexMap}
                selectedLeaf={selectedLeaf}
                leafCount={leafCount}
                heldTabs={heldTabs}
                onSelectLeaf={onSelectLeaf}
                onRemoveTab={onRemoveTab}
                onRemoveLeaf={onRemoveLeaf}
                onSplit={onSplit}
                onAddTab={onAddTab}
                onMoveTab={onMoveTab}
                onPickTab={onPickTab}
                onSplitContainer={onSplitContainer}
                onUpdateSizes={onUpdateSizes}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface SizeBadgeProps {
  size: number;
  isCustom: boolean;
  splitNode: WorkspaceSplitNode;
  childIndex: number;
  onUpdateSizes: (splitNode: WorkspaceSplitNode, sizes: number[] | null) => void;
}

function SizeBadge({ size, isCustom, splitNode, childIndex, onUpdateSizes }: SizeBadgeProps) {
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState<number | "">("");

  const handleStartEdit = (e: React.MouseEvent) => {
    e.stopPropagation();
    setEditValue(Math.round(size));
    setEditing(true);
  };

  const handleCommit = () => {
    setEditing(false);
    if (editValue === "" || editValue < 10) return;
    const newSize = editValue;

    const count = splitNode.children.length;
    const currentSizes = splitNode.sizes ?? Array(count).fill(100 / count);
    const oldSize = currentSizes[childIndex];
    const diff = newSize - oldSize;

    // Redistribute the difference proportionally among siblings
    const otherTotal = currentSizes.reduce((sum, s, i) => (i === childIndex ? sum : sum + s), 0);
    const newSizes = currentSizes.map((s, i) => {
      if (i === childIndex) return newSize;
      if (otherTotal === 0) return (100 - newSize) / (count - 1);
      return Math.max(10, s - (diff * s) / otherTotal);
    });

    // Normalize to sum to 100
    const total = newSizes.reduce((a, b) => a + b, 0);
    const normalized = newSizes.map((s) => (s / total) * 100);

    onUpdateSizes(splitNode, normalized);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (isImeComposing(e)) return;
    if (e.key === "Enter") handleCommit();
    if (e.key === "Escape") setEditing(false);
  };

  if (editing) {
    return (
      <NumberInput
        className="layout-size-input"
        min={10}
        max={90}
        value={editValue}
        onValueChange={setEditValue}
        onBlur={handleCommit}
        onKeyDown={handleKeyDown}
        autoFocus
        onClick={(e) => e.stopPropagation()}
        data-testid="layout-size-input"
      />
    );
  }

  return (
    <Tooltip content="Click to edit size" side="top">
      <button
        className={`layout-size-badge ${isCustom ? "layout-size-badge--custom" : ""}`}
        onClick={handleStartEdit}
        aria-label="Click to edit size"
        data-testid="layout-size-badge"
      >
        {Math.round(size)}%
      </button>
    </Tooltip>
  );
}
