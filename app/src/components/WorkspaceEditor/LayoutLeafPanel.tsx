import { useDroppable } from "@dnd-kit/core";
import { SquareSplitHorizontal, SquareSplitVertical, SquareX, Plus } from "lucide-react";
import { Button, Tooltip, EmptyState } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { DROP_LIST_OVER_CLASS } from "@/hooks/useListReorder";
import { t } from "@/i18n/catalog";
import type { WorkspaceLeafNode, WorkspaceTabDef } from "@/types/workspace";
import { LayoutTabRow } from "./LayoutTabRow";
import { LAYOUT_PANEL_DROP_TYPE, LAYOUT_TAB_DRAG_TYPE, layoutPanelDropId } from "./layoutTabDrag";

/** Props of {@link LayoutLeafPanel}. */
export interface LayoutLeafPanelProps {
  node: WorkspaceLeafNode;
  idx: number;
  isSelected: boolean;
  leafCount: number;
  heldTabs: ReadonlySet<WorkspaceTabDef>;
  onSelect: () => void;
  onRemoveTab: (tabIdx: number) => void;
  /** The move keys on a tab's handle (#9947). */
  onMoveTab: (tabIdx: number, delta: -1 | 1, name: string) => void;
  /** Pick a connection in place of a tab's deleted one (#9947). */
  onPickTab: (tabIdx: number) => void;
  onRemove: () => void;
  onSplitH: () => void;
  onSplitV: () => void;
  onAddTab: () => void;
}

/**
 * One panel of the layout designer: its split, add and remove actions, and its
 * tabs. Its tab list takes a dragged tab (#9947), so a tab can move to another
 * panel, an empty one too; an empty panel offers Add connection as a button.
 */
export function LayoutLeafPanel({
  node,
  idx,
  isSelected,
  leafCount,
  heldTabs,
  onSelect,
  onRemoveTab,
  onMoveTab,
  onPickTab,
  onRemove,
  onSplitH,
  onSplitV,
  onAddTab,
}: LayoutLeafPanelProps) {
  const drop = useDroppable({
    id: layoutPanelDropId(idx),
    data: { type: LAYOUT_PANEL_DROP_TYPE, leaf: idx },
  });
  const dropOver = drop.isOver && drop.active?.data.current?.type === LAYOUT_TAB_DRAG_TYPE;
  const className = ["layout-leaf", isSelected && "layout-leaf--selected"]
    .filter(Boolean)
    .join(" ");
  const removePanelLabel = t(
    node.tabs.length > 0 ? "workspace.layout.removePanelAndTabs" : "workspace.layout.removePanel"
  );

  return (
    // A named group of the panel's controls. Focus entering it selects the
    // panel (the keyboard path); a click anywhere on it does the same.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- the click is the pointer twin of onFocus
    <div
      className={className}
      role="group"
      aria-label={`Panel ${idx + 1}`}
      onFocus={onSelect}
      onClick={onSelect}
      data-testid={`layout-leaf-${idx}`}
    >
      <div className="layout-leaf__header">
        <div className="layout-leaf__actions">
          <Tooltip content="Split right" side="top">
            <Button
              variant="secondary"
              size="xs"
              iconOnly
              icon={<SquareSplitHorizontal size={ICON_SIZE.xs} />}
              onClick={(e) => {
                e.stopPropagation();
                onSplitH();
              }}
              aria-label="Split right"
              data-testid={`layout-leaf-split-h-${idx}`}
            />
          </Tooltip>
          <Tooltip content="Split down" side="top">
            <Button
              variant="secondary"
              size="xs"
              iconOnly
              icon={<SquareSplitVertical size={ICON_SIZE.xs} />}
              onClick={(e) => {
                e.stopPropagation();
                onSplitV();
              }}
              aria-label="Split down"
              data-testid={`layout-leaf-split-v-${idx}`}
            />
          </Tooltip>
          <Tooltip content={t("workspace.layout.addConnection")} side="top">
            <Button
              variant="secondary"
              size="xs"
              iconOnly
              icon={<Plus size={ICON_SIZE.xs} />}
              onClick={(e) => {
                e.stopPropagation();
                onAddTab();
              }}
              aria-label={t("workspace.layout.addConnection")}
              data-testid={`layout-leaf-add-tab-${idx}`}
            />
          </Tooltip>
        </div>
        {leafCount > 1 && (
          // Its own glyph, so it is not read as the first tab's remove ✕ below it (#8544).
          <Tooltip content={removePanelLabel} side="top">
            <button
              className="layout-leaf__remove"
              onClick={(e) => {
                e.stopPropagation();
                onRemove();
              }}
              aria-label={removePanelLabel}
              data-testid={`layout-remove-leaf-${idx}`}
            >
              <SquareX size={ICON_SIZE.xs} aria-hidden />
            </button>
          </Tooltip>
        )}
      </div>
      <div
        ref={drop.setNodeRef}
        className={dropOver ? `layout-leaf__tabs ${DROP_LIST_OVER_CLASS}` : "layout-leaf__tabs"}
        data-testid={`layout-leaf-tabs-${idx}`}
      >
        {node.tabs.length === 0 ? (
          <EmptyState
            title={t("workspace.layout.emptyPanel")}
            action={
              <Button
                variant="secondary"
                size="sm"
                icon={<Plus size={ICON_SIZE.sm} />}
                onClick={(e) => {
                  e.stopPropagation();
                  onAddTab();
                }}
                data-testid={`layout-leaf-empty-add-${idx}`}
              >
                {t("workspace.layout.addConnection")}
              </Button>
            }
            data-testid="layout-leaf-empty"
          />
        ) : (
          node.tabs.map((tab, tabIdx) => (
            <LayoutTabRow
              key={tabIdx}
              tab={tab}
              slot={{ leaf: idx, tab: tabIdx }}
              held={heldTabs.has(tab)}
              onRemove={() => onRemoveTab(tabIdx)}
              onMove={(delta, name) => onMoveTab(tabIdx, delta, name)}
              onPick={() => onPickTab(tabIdx)}
              testId={`layout-tab-${idx}-${tabIdx}`}
              removeTestId={`layout-remove-tab-${idx}-${tabIdx}`}
            />
          ))
        )}
      </div>
    </div>
  );
}
