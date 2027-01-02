import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Layers, X } from "lucide-react";
import { DndContext, DragEndEvent } from "@dnd-kit/core";
import { DND_KEYBOARD_ROUTE, useDndSetup } from "@/components/ui/dndSetup";
import { pointerDragAttributes } from "@/components/ui/dragAttributes";
import { SortableContext, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { sortableTransform } from "@/components/ui/sortableTransform";
import { useAppStore } from "@/store/appStore";
import { useActiveTabGroupId, useLayoutTabGroups } from "@/store/layoutSelectors";
import { TabGroup } from "@/types/terminal";
import { closeOtherTabGroupsGuarded, closeTabGroupGuarded } from "@/utils/tabGroupCloseGuard";
import { useInlineRename } from "@/hooks/useInlineRename";
import { ColorPickerDialog } from "./ColorPickerDialog";
import {
  Tooltip,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  InlineRenameInput,
  MenuAfterCloseContext,
  RenameMenuItem,
  useMenuAfterClose,
  type InlineRenameInputProps,
} from "@/components/ui";
import { actionLabel, actionMenuEntry, actionTitle } from "@/services/actionLabel";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./TabGroupChips.css";
import { CutName } from "@/components/ui/TruncatedText";
import { useEdgeOverflowMarks } from "@/hooks/useEdgeOverflowMarks";
import { cutNameMinWidth } from "@/utils/ellipsisGap";
import { rectToLayoutScale, toLayoutPx } from "@/utils/interfaceZoom";
import { chipsInView } from "@/utils/chipOverflow";
import { TabGroupOverflowMenu } from "./TabGroupOverflowMenu";
import { MoveLeftRightItems, TabManagementColor } from "./TabManagementMenu";
import { MoveToWindowSubmenu } from "./MoveToWindowSubmenu";
import { useMoveToWindowPicker } from "@/hooks/useMoveToWindowPicker";
import type { MoveWindowTarget, WindowInfo } from "@/types/window";
import { TabMenuEntries, type TabMenuEntry } from "./terminalTabMenuItems";
import { TabActivityMark } from "./TabActivityMark";
import { tabGroupActivity, type TabGroupActivity } from "./tabGroupActivity";
import { useTabActivityOf } from "./useTabActivity";
import { focusRovingTab, rovingTabIndexFromKey } from "@/utils/rovingTablist";

/** The "N more" button's width before it was ever measured (CSS pixels). */
const MORE_WIDTH_ESTIMATE = 64;

// One options object, so dnd-kit keeps its sensor across renders (#6623).
const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 5 } };

/**
 * Toolbar chip area for workspace-level tab groups.
 *
 * Chips are pill-shaped to distinguish them from file-tab-shaped terminal tabs.
 * With a single group there is nothing to switch to, so no chip renders: a lone
 * "Main" pill read as a tab above an empty tab row (#5849). The add
 * control then reads "New tab group" in words, and once chips show it is an
 * icon after them. Either way its glyph is a stack, never a "+": the toolbar's
 * only "+" opens a new terminal. The control stays rendered in both states
 * because dropping a dragged tab on it moves the tab into a new group.
 *
 * Chips shrink to their narrowest (a two-character head, "…" and the whole
 * tail) before any leaves the strip; the chips that still do not fit move into
 * an "N more" menu, so no chip ever shows with its tail clipped (#6491).
 *
 * The chips in view are a roving `tablist`, with the tab strip's own helper
 * (#9420): the shown group's chip is the one Tab stop, Arrow/Home/End move
 * focus between the chips (manual activation: Enter/Space or a click shows a
 * group), and "N more" and the add control are their own Tab stops after it.
 */
export function TabGroupChips() {
  const tabGroups = useLayoutTabGroups();
  const activeTabGroupId = useActiveTabGroupId();
  const setActiveTabGroup = useAppStore((s) => s.setActiveTabGroup);
  const addTabGroup = useAppStore((s) => s.addTabGroup);
  const renameTabGroup = useAppStore((s) => s.renameTabGroup);
  const setTabGroupColor = useAppStore((s) => s.setTabGroupColor);
  const reorderTabGroups = useAppStore((s) => s.reorderTabGroups);
  const draggingTabId = useAppStore((s) => s.draggingTabId);
  const moveTabGroupToWindow = useAppStore((s) => s.moveTabGroupToWindow);
  // "Move group to window ▸" lists the windows open as the menu opens (#8685).
  const picker = useMoveToWindowPicker();
  // A bell or output in a group's tabs shows on its chip (#8436).
  const activityOf = useTabActivityOf();
  const activityByGroup = useMemo(
    () => new Map(tabGroups.map((g) => [g.id, tabGroupActivity(g, activityOf)])),
    [tabGroups, activityOf]
  );

  // F2, double-click and "Rename" rename a chip in place (#7929), with the
  // one inline-rename hook of every named item.
  const renaming = useInlineRename({
    rename: (id, name) => renameTabGroup(id, name),
    focusRow: (id) =>
      document.querySelector<HTMLElement>(`[data-testid="tab-group-chip-${id}"]`)?.focus(),
  });
  const [colorGroupId, setColorGroupId] = useState<string | null>(null);
  const newTabGroupText = actionLabel("new-tab-group");
  const newTabGroupLabel = actionTitle("new-tab-group");
  const showChips = tabGroups.length > 1;
  // Chips past the strip's edge fade out there, never a clipped "Product…c" (#6452).
  const overflowRef = useEdgeOverflowMarks<HTMLDivElement>();
  const { hiddenIds, stripRef } = useChipOverflow(
    tabGroups,
    activeTabGroupId,
    showChips,
    activityByGroup
  );
  const setStrip = useCallback(
    (el: HTMLDivElement | null) => {
      stripRef.current = el;
      overflowRef(el);
    },
    [overflowRef, stripRef]
  );
  const visibleGroups = useMemo(() => {
    const hidden = new Set(hiddenIds);
    return tabGroups.filter((g) => !hidden.has(g.id));
  }, [tabGroups, hiddenIds]);

  // A chip moves from the keyboard through its menu's Move left/right (#8589).
  const dnd = useDndSetup({
    pointer: POINTER_SENSOR_OPTIONS,
    keyboardRoute: DND_KEYBOARD_ROUTE.menu,
    nameOf: (item) => tabGroups.find((g) => g.id === item.id)?.name,
  });

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const fromIndex = tabGroups.findIndex((g) => g.id === active.id);
      const toIndex = tabGroups.findIndex((g) => g.id === over.id);
      if (fromIndex !== -1 && toIndex !== -1) {
        reorderTabGroups(fromIndex, toIndex);
      }
    },
    [tabGroups, reorderTabGroups]
  );

  // Both the chip X and the "Close group" item go through the shared guard, which
  // confirms before ending the group's live sessions or unsaved editors.
  const handleClose = useCallback((groupId: string, e?: React.SyntheticEvent) => {
    e?.stopPropagation();
    closeTabGroupGuarded(groupId);
  }, []);

  // Arrow/Home/End move focus between the chips in view, as in the tab strip
  // (#9420). A chip's own keys (F2, Delete, Ctrl/Cmd+Shift+Arrow) stop first.
  const handleChipsKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const current = rovingTabIndexFromKey(e);
    if (current !== -1) focusRovingTab(e, current);
  };

  return (
    <div className="tab-group-chips" data-testid="tab-group-chips" ref={setStrip}>
      {showChips && (
        <DndContext {...dnd} onDragEnd={handleDragEnd}>
          <SortableContext
            items={visibleGroups.map((g) => g.id)}
            strategy={horizontalListSortingStrategy}
          >
            {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tablist: focus lives on its tabs (WAI-ARIA APG), and this catches their keys */}
            <div
              className="tab-group-chips__list"
              role="tablist"
              aria-label="Tab groups"
              aria-orientation="horizontal"
              onKeyDown={handleChipsKeyDown}
              data-testid="tab-group-chips-list"
            >
              {visibleGroups.map((group) => {
                const index = tabGroups.indexOf(group);
                return (
                  <TabGroupChip
                    key={group.id}
                    group={group}
                    siblingNames={tabGroups.map((g) => g.name)}
                    activity={activityByGroup.get(group.id)}
                    isActive={group.id === activeTabGroupId}
                    canClose={tabGroups.length > 1}
                    isDropTarget={!!draggingTabId && group.id !== activeTabGroupId}
                    onClick={() => setActiveTabGroup(group.id)}
                    onClose={(e) => handleClose(group.id, e)}
                    onCloseOthers={() => closeOtherTabGroupsGuarded(group.id)}
                    onNewGroup={() => addTabGroup()}
                    onRename={() => renaming.start(group.id)}
                    // Clearing the name restores the automatic "Group N".
                    rename={renaming.fieldFor(group.id, group.name, `Group ${index + 1}`)}
                    onSetColor={() => setColorGroupId(group.id)}
                    moveToWindow={{
                      windows: picker.windows,
                      currentWindowLabel: picker.currentWindowLabel,
                      onMove: (target) => void moveTabGroupToWindow(group.id, target),
                    }}
                    onContextMenuOpenChange={picker.refreshOnOpen}
                    onMoveLeft={index > 0 ? () => reorderTabGroups(index, index - 1) : undefined}
                    onMoveRight={
                      index < tabGroups.length - 1
                        ? () => reorderTabGroups(index, index + 1)
                        : undefined
                    }
                  />
                );
              })}
            </div>
          </SortableContext>
        </DndContext>
      )}
      {showChips && hiddenIds.length > 0 && (
        <TabGroupOverflowMenu
          groups={tabGroups}
          activeGroupId={activeTabGroupId}
          hiddenIds={hiddenIds}
          activityByGroup={activityByGroup}
          onSelect={setActiveTabGroup}
        />
      )}
      <Tooltip content={newTabGroupLabel} side="bottom">
        <button
          className={`tab-group-chips__add ui-hit-target${showChips ? "" : " tab-group-chips__add--labelled"}${draggingTabId ? " tab-group-chips__add--drop-target" : ""}`}
          onClick={() => addTabGroup()}
          aria-label={newTabGroupLabel}
          data-testid="tab-group-add"
          data-new-group-btn="true"
          data-icon="tab-group"
        >
          <Layers size={ICON_SIZE.sm} aria-hidden />
          {!showChips && <span className="tab-group-chips__add-text">{newTabGroupText}</span>}
        </button>
      </Tooltip>
      {/* The group's accent dot, set from the chip menu's Set Color. */}
      <ColorPickerDialog
        open={colorGroupId !== null}
        onOpenChange={(open) => {
          if (!open) setColorGroupId(null);
        }}
        currentColor={tabGroups.find((g) => g.id === colorGroupId)?.color}
        onColorChange={(color) => {
          if (colorGroupId) setTabGroupColor(colorGroupId, color);
        }}
      />
    </div>
  );
}

/**
 * Which chips leave the strip for the "N more" menu (#6491). Each chip is
 * counted at its narrowest: a cut chip's `min-width` (set by the chip), a chip
 * whose name is not cut at its own width (it does not shrink). Widths of chips
 * out of the strip are remembered from when they were in it; a chip renamed
 * while out of it brings every chip back for one measuring pass (in a layout
 * effect, so it never paints).
 */
function useChipOverflow(
  tabGroups: readonly TabGroup[],
  activeId: string | null,
  showChips: boolean,
  activityByGroup: ReadonlyMap<string, TabGroupActivity>
): { hiddenIds: readonly string[]; stripRef: React.MutableRefObject<HTMLDivElement | null> } {
  const stripRef = useRef<HTMLDivElement | null>(null);
  // A chip's width holds for its name and its activity mark (#8436).
  const widths = useRef(new Map<string, { name: string; mark: string; width: number }>());
  const moreWidth = useRef(MORE_WIDTH_ESTIMATE);
  const [hiddenIds, setHiddenIds] = useState<readonly string[]>([]);

  const fit = useCallback(() => {
    const strip = stripRef.current;
    const update = (next: readonly string[]) =>
      setHiddenIds((prev) =>
        prev.length === next.length && prev.every((id, i) => id === next[i]) ? prev : next
      );
    if (!strip || !showChips) return update([]);
    // Rects are viewport px; the strip's width, padding and a chip's written
    // min-width are layout px, which the interface zoom scales (#8738).
    const scale = rectToLayoutScale();
    for (const chip of strip.querySelectorAll<HTMLElement>(".tab-group-chip[data-tab-group-id]")) {
      const id = chip.dataset.tabGroupId ?? "";
      const min = parseFloat(chip.style.minWidth);
      const width = min > 0 ? min : toLayoutPx(chip.getBoundingClientRect().width, scale);
      widths.current.set(id, {
        name: chip.dataset.tabGroupName ?? "",
        mark: chip.dataset.tabGroupActivity ?? "",
        width,
      });
    }
    const more = strip.querySelector<HTMLElement>(".tab-group-chips__more");
    if (more) {
      moreWidth.current =
        toLayoutPx(more.getBoundingClientRect().width, scale) || moreWidth.current;
    }
    const known = tabGroups.map((g) => {
      const w = widths.current.get(g.id);
      const mark = activityByGroup.get(g.id)?.mark ?? "";
      return w && w.name === g.name && w.mark === mark ? w.width : undefined;
    });
    if (known.some((w) => w === undefined)) return update([]);
    const style = getComputedStyle(strip);
    const px = (v: string) => parseFloat(v) || 0;
    const gap = px(style.columnGap);
    const add = strip.querySelector<HTMLElement>(".tab-group-chips__add");
    const room =
      strip.clientWidth -
      px(style.paddingLeft) -
      px(style.paddingRight) -
      (add ? toLayoutPx(add.getBoundingClientRect().width, scale) + gap : 0);
    const inView = chipsInView({
      widths: known as number[],
      activeIndex: tabGroups.findIndex((g) => g.id === activeId),
      room,
      gap,
      moreWidth: moreWidth.current,
    });
    update(tabGroups.filter((_, i) => !inView[i]).map((g) => g.id));
  }, [tabGroups, activeId, showChips, activityByGroup]);

  // Re-fit after every render that changed the chips or which are shown.
  useLayoutEffect(() => fit(), [fit, hiddenIds]);

  useEffect(() => {
    const strip = stripRef.current;
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(() => fit()) : null;
    if (strip) resize?.observe(strip);
    let live = true;
    // The chips re-measure their names once the fonts load; fit after them.
    void document.fonts?.ready.then(() => {
      if (live) fit();
    });
    return () => {
      live = false;
      resize?.disconnect();
    };
  }, [fit]);

  return { hiddenIds, stripRef };
}

/**
 * How wide a chip is besides its name: its padding, border, gaps and the
 * other children (dot, close glyph). Measured from the parts, not as the
 * chip's width minus the name's, which is wrong while the name overflows.
 */
function chipChrome(chip: HTMLElement, name: HTMLElement): number {
  const style = getComputedStyle(chip);
  const px = (v: string) => parseFloat(v) || 0;
  const others = Array.from(chip.children).filter((c) => c !== name);
  const gaps = px(style.columnGap) * others.length;
  const box =
    px(style.paddingLeft) +
    px(style.paddingRight) +
    px(style.borderLeftWidth) +
    px(style.borderRightWidth);
  // Rects are viewport px; the result is written as a layout-px min-width (#8738).
  const scale = rectToLayoutScale();
  return others.reduce(
    (sum, c) => sum + toLayoutPx(c.getBoundingClientRect().width, scale),
    box + gaps
  );
}

/** What a chip's "Move group to window ▸" needs (#8685). */
export interface GroupMoveToWindow {
  /** The open windows, read as the menu opened. */
  windows: WindowInfo[];
  /** The window the chip is in, listed as "current". */
  currentWindowLabel: string | null;
  /** Move the whole group to a new or existing window. */
  onMove: (target: MoveWindowTarget) => void;
}

/** The actions a tab-group chip's menu is built from (#8362). */
export interface TabGroupChipMenuInput {
  /** Rename the group in place (#7929). */
  onRename: () => void;
  /** Open a new tab group, as the "New tab group" control does. */
  onNewGroup: () => void;
  /** Move the group one place left; omitted on the first group. */
  onMoveLeft?: () => void;
  /** Move the group one place right; omitted on the last group. */
  onMoveRight?: () => void;
  /** Pick the group's accent colour. */
  onSetColor: () => void;
  /** "Move group to window ▸" (#8685): the windows it lists and the move. */
  moveToWindow?: GroupMoveToWindow;
  /** Close the group through the guard; omitted while it is the only group. */
  onClose?: () => void;
  /**
   * Close every other group through the guard, with one confirmation for all
   * of them (#8382); omitted while it is the only group.
   */
  onCloseOthers?: () => void;
}

/**
 * The ordered item list of a tab-group chip's menu (#8362). It is built from
 * the tab menu's own pieces and rendered by the same {@link TabMenuEntries}, so
 * the two menus share their icons, key hints and order: the identity items
 * first, then moving, then the colour, and closing last (Close group, then
 * Close other groups, as the tab menu's Close, then Close others). Every item with a key
 * shows it: F2, the New tab group and Close tab group bindings, and the
 * chip's own Ctrl/Cmd+Shift+Arrow reorder keys.
 */
export function tabGroupChipMenuItems(input: TabGroupChipMenuInput): TabMenuEntry[] {
  const entries: TabMenuEntry[] = [
    {
      kind: "node",
      key: "identity",
      node: <RenameMenuItem onSelect={input.onRename} testId="tab-group-ctx-rename" />,
    },
    {
      kind: "item",
      testId: "tab-group-ctx-new",
      icon: Layers,
      ...actionMenuEntry("new-tab-group"),
      onSelect: input.onNewGroup,
    },
    { kind: "separator" },
    {
      kind: "node",
      key: "move",
      node: (
        <>
          <MoveLeftRightItems
            onMoveLeft={input.onMoveLeft}
            onMoveRight={input.onMoveRight}
            keys="tabGroupChip"
            testIdPrefix="tab-group-ctx"
          />
          {/* The tab menu's own submenu, for the whole group (#8685). */}
          {input.moveToWindow && (
            <MoveToWindowSubmenu
              label="Move group to window"
              testIdPrefix="tab-group-ctx-move-window"
              windows={input.moveToWindow.windows}
              currentWindowLabel={input.moveToWindow.currentWindowLabel}
              onMoveToNewWindow={() => input.moveToWindow?.onMove({ kind: "new" })}
              onMoveToWindow={(label) => input.moveToWindow?.onMove({ kind: "existing", label })}
            />
          )}
        </>
      ),
    },
    { kind: "separator" },
    {
      kind: "node",
      key: "color",
      node: <TabManagementColor onSetColor={input.onSetColor} testId="tab-group-ctx-color" />,
    },
  ];
  if (input.onClose) {
    entries.push(
      { kind: "separator" },
      {
        kind: "item",
        testId: "tab-group-ctx-close",
        icon: X,
        ...actionMenuEntry("close-tab-group"),
        onSelect: input.onClose,
      }
    );
  }
  if (input.onCloseOthers) {
    if (!input.onClose) entries.push({ kind: "separator" });
    entries.push({
      kind: "item",
      testId: "tab-group-ctx-close-others",
      label: "Close other groups",
      icon: X,
      onSelect: input.onCloseOthers,
    });
  }
  return entries;
}

interface TabGroupChipProps {
  group: TabGroup;
  /** Every chip's name: a name sharing their start keeps where it differs (#6452). */
  siblingNames: readonly string[];
  /** The unseen activity of the group's tabs, drawn after its name (#8436). */
  activity?: TabGroupActivity;
  isActive: boolean;
  canClose: boolean;
  isDropTarget: boolean;
  onClick: () => void;
  /** Close the group; the chip's X passes its click so it does not also select. */
  onClose: (e?: React.SyntheticEvent) => void;
  /** Close every other group (the menu's "Close other groups", #8382). */
  onCloseOthers: () => void;
  /** Open a new tab group (the menu's "New tab group"). */
  onNewGroup: () => void;
  onRename: () => void;
  /** The inline rename field while the chip is being renamed (#7929). */
  rename?: InlineRenameInputProps;
  /** Open the colour picker for the group's accent dot. */
  onSetColor: () => void;
  /**
   * Move the group one place left — the keyboard/menu alternative to dragging
   * its chip (#4329). Omitted on the first group, which disables the item.
   */
  onMoveLeft?: () => void;
  /** Move the group one place right (#4329). Omitted on the last group. */
  onMoveRight?: () => void;
  /** "Move group to window ▸" (#8685). */
  moveToWindow?: GroupMoveToWindow;
  /** The chip's menu opened or closed: the window list is read again. */
  onContextMenuOpenChange?: (open: boolean) => void;
}

function TabGroupChip({
  group,
  siblingNames,
  activity,
  isActive,
  canClose,
  isDropTarget,
  onClick,
  onClose,
  onCloseOthers,
  onNewGroup,
  onRename,
  rename,
  onSetColor,
  onMoveLeft,
  onMoveRight,
  moveToWindow,
  onContextMenuOpenChange,
}: TabGroupChipProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: group.id,
    disabled: rename !== undefined,
  });
  // "Rename" opens the field once the menu has closed (#7929).
  const afterClose = useMenuAfterClose();

  // Keyboard close: the X is a pointer-only glyph (a button nested
  // in the chip button is invalid), so Delete/Backspace on the focused chip
  // closes the group through the same guarded path.
  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    // F2 renames the group in place (#7929).
    if (plain && e.key === "F2") {
      e.preventDefault();
      e.stopPropagation();
      onRename();
      return;
    }
    if (
      canClose &&
      (e.key === "Delete" || e.key === "Backspace") &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey
    ) {
      e.preventDefault();
      onClose(e);
      return;
    }
    // Ctrl/Cmd+Shift+Arrow moves the group, as it moves a focused tab (#8362).
    const isMove = (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey;
    if (isMove && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      e.stopPropagation();
      (e.key === "ArrowLeft" ? onMoveLeft : onMoveRight)?.();
      return;
    }
    listeners?.onKeyDown?.(e);
  };

  // A chip gives way to its neighbours down to its name's tail, the "…" and a
  // few head characters, never further (#6452): the tail is never clipped.
  const nameRef = useRef<HTMLSpanElement | null>(null);
  const siblingKey = siblingNames.join("\n");
  const renaming = rename !== undefined;
  useLayoutEffect(() => {
    const name = nameRef.current;
    if (!name) return;
    const chip = name.parentElement;
    const apply = () => {
      const min = cutNameMinWidth(name);
      name.style.minWidth = min > 0 ? `${min}px` : "";
      // The chip's dot, close glyph and padding stay beside the name.
      if (chip) chip.style.minWidth = min > 0 ? `${Math.ceil(min + chipChrome(chip, name))}px` : "";
    };
    apply();
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) apply();
    });
    return () => {
      live = false;
    };
    // A chip back from renaming is a new button, and a mark that came or went
    // (#8436) changes its chrome: measure it again.
  }, [group.name, siblingKey, renaming, activity?.mark]);

  const style: React.CSSProperties = {
    transform: sortableTransform(transform),
    transition,
    opacity: isDragging ? 0.5 : undefined,
  };

  // Being renamed, the chip is the field: an input cannot sit in a button.
  if (rename) {
    return (
      <span
        ref={setNodeRef}
        style={style}
        className={`tab-group-chip tab-group-chip--renaming${isActive ? " tab-group-chip--active" : ""}`}
        data-testid={`tab-group-chip-${group.id}`}
        data-tab-group-id={group.id}
        data-tab-group-name={group.name}
      >
        {group.color && (
          <span className="tab-group-chip__dot" style={{ backgroundColor: group.color }} />
        )}
        <InlineRenameInput {...rename} testId={`tab-group-rename-input-${group.id}`} />
      </span>
    );
  }

  return (
    <MenuAfterCloseContext.Provider value={afterClose}>
      <ContextMenuRoot onOpenChange={onContextMenuOpenChange}>
        <ContextMenuTrigger asChild>
          <button
            ref={setNodeRef}
            style={style}
            {...pointerDragAttributes(attributes)}
            {...listeners}
            // A tab of the chips' roving tablist (#9420): the shown group's
            // chip is the one Tab stop; after dnd-kit's role and tabIndex.
            role="tab"
            aria-selected={isActive}
            tabIndex={isActive ? 0 : -1}
            className={`tab-group-chip${isActive ? " tab-group-chip--active" : ""}${isDropTarget ? " tab-group-chip--drop-target" : ""}`}
            onClick={onClick}
            onDoubleClick={onRename}
            onKeyDown={handleKeyDown}
            aria-keyshortcuts={canClose ? "F2 Delete" : "F2"}
            data-testid={`tab-group-chip-${group.id}`}
            data-tab-group-id={group.id}
            data-tab-group-name={group.name}
            data-tab-group-activity={activity?.mark}
          >
            {group.color && (
              <span className="tab-group-chip__dot" style={{ backgroundColor: group.color }} />
            )}
            <span className="tab-group-chip__name" ref={nameRef}>
              {/* Above the chip: beside it, it would lie on the next chips. */}
              <CutName text={group.name} siblings={siblingNames} tooltip side="top" />
            </span>
            {/* The group's tabs rang or printed (#8436): the strip's mark, named
              for them, so the chip reads "Staging, 1 bell". */}
            {activity?.mark && (
              <TabActivityMark
                activity={activity.mark}
                label={activity.words}
                className="tab-group-chip__activity"
                testId={`tab-group-chip-activity-${group.id}`}
              />
            )}
            {/* Pointer-only close glyph, hidden from assistive tech:
              keyboard users press Delete on the chip or use "Close group". */}
            {canClose && (
              <span
                className="tab-group-chip__close ui-hit-target"
                onClick={onClose}
                data-testid="tab-group-chip-close"
                aria-hidden
              >
                <X size={ICON_SIZE.xs} />
              </span>
            )}
          </button>
        </ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={afterClose.onCloseAutoFocus}>
          <TabMenuEntries
            entries={tabGroupChipMenuItems({
              onRename,
              onNewGroup,
              onMoveLeft,
              onMoveRight,
              onSetColor,
              moveToWindow,
              onClose: canClose ? () => onClose() : undefined,
              onCloseOthers: canClose ? onCloseOthers : undefined,
            })}
          />
        </ContextMenuContent>
      </ContextMenuRoot>
    </MenuAfterCloseContext.Provider>
  );
}
