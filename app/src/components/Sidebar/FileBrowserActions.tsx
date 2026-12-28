import React, { Fragment, useCallback, useLayoutEffect, useRef, useState } from "react";
import { Folder, MoreHorizontal } from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuGroup,
  MenuLabel,
  MenuSeparator,
  Tooltip,
} from "@/components/ui";
import { useElementWidth } from "@/hooks/useElementWidth";
import { layoutRectOf } from "@/utils/interfaceZoom";
import { getBasename } from "@/utils/paths";
import { ActionMenuEntry, InlineMenuButton, keepFieldFocus } from "./FileBrowserActionMenu";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
import { rowTooltipPlacement } from "@/components/ui/rowTooltipPlacement";
/** Menu section of a {@link FileBrowserAction}; sections are split by separators. */
export type FileBrowserActionGroup = "navigate" | "terminal" | "create" | "view" | "open";

/** Section order of the overflow menu. */
const GROUP_ORDER: FileBrowserActionGroup[] = ["navigate", "terminal", "create", "view", "open"];

/**
 * The small label over a menu section whose entries only make sense together
 * (#7622): the two terminal-folder commands, one per direction.
 */
const GROUP_LABELS: Partial<Record<FileBrowserActionGroup, string>> = { terminal: "Terminal" };

/**
 * One action of the file browser's header (#5520). An action with an `inline`
 * priority is an icon button while the row has room for it; every other action
 * — and every inline one the row cannot fit — is a labelled entry of the "…"
 * overflow menu. The same `testId` marks the button and the menu entry.
 */
export interface FileBrowserAction {
  /** Stable key. */
  id: string;
  /** Accessible name of the button, and the text of its menu entry. */
  label: string;
  /** Tooltip of the inline button (defaults to `label`). */
  tooltip?: React.ReactNode;
  /** Icon of the button and of its menu entry. */
  icon: React.ReactNode;
  /**
   * Stable name of the icon, exposed as `data-icon` on the inline button so
   * the product run can tell look-alike glyphs apart (#5624).
   */
  iconName?: string;
  onClick?: () => void;
  disabled?: boolean;
  /**
   * Why a disabled action is off (#9283), or `null`: its menu entry stays
   * reachable by the arrows and says why. Without one the entry is plainly
   * disabled (nothing to act on: no history to go back to).
   */
  disabledReason?: string | null;
  /** `data-testid` of the button and of its menu entry. */
  testId: string;
  /** Overflow-menu section. */
  group: FileBrowserActionGroup;
  /**
   * Inline priority: lower numbers stay inline longest as the row narrows.
   * Omit to keep the action in the overflow menu only.
   */
  inline?: number;
  /** Never moved into the menu, whatever the width (the row's core navigation). */
  pinned?: boolean;
  /** A toggle: `aria-pressed` inline, a checkbox entry in the menu. */
  checked?: boolean;
  /** `aria-busy` of the inline button (Refresh while a listing is in flight). */
  busy?: boolean;
  /** Visible text beside the icon of the inline button (e.g. "Refreshing…"). */
  inlineText?: string;
  /**
   * A menu button (#5832): inline, a "+ ▾" button opening these entries; in the
   * overflow menu, a sub-menu of them. The entries' own `inline` is ignored.
   */
  children?: FileBrowserAction[];
  /**
   * The action opens an inline field that takes the focus ("New ▸ File"): as a
   * menu entry it runs only after the menu closed and returned focus (#5832).
   */
  opensField?: boolean;
  /**
   * Render this node in the menu instead of a plain entry — e.g. a sub-menu.
   * Such an action is always menu-only.
   */
  menuNode?: React.ReactNode;
}

/** Inputs of {@link fitInlineActions}, all widths in CSS pixels. */
export interface FitInlineInput {
  /** Width of the action row, or `null` when unknown (no layout yet: fit all). */
  available: number | null;
  /** Width of each inline candidate, in priority order (most important first). */
  widths: number[];
  /** How many leading candidates are pinned (always inline). */
  pinned: number;
  /** Width of the "…" trigger. */
  triggerWidth: number;
  /** Flex gap between adjacent controls. */
  gap: number;
}

/**
 * How many of the priority-ordered inline candidates fit beside the "…"
 * trigger. Never fewer than the pinned ones; an unknown width fits them all.
 */
export function fitInlineActions({
  available,
  widths,
  pinned,
  triggerWidth,
  gap,
}: FitInlineInput): number {
  if (available === null) return widths.length;
  // Sub-pixel rounding in measured widths must not drop an action that fits.
  const slack = 0.5;
  let used = triggerWidth;
  let count = 0;
  for (const w of widths) {
    if (used + gap + w > available + slack) break;
    used += gap + w;
    count++;
  }
  return Math.max(Math.min(pinned, widths.length), count);
}

/** Fallback icon-button width when layout cannot be measured (jsdom). */
const FALLBACK_ICON_WIDTH = 28;
/** Fallback flex gap (`--spacing-xxs`). */
const FALLBACK_GAP = 2;
/** Estimated width of an inline button's visible text, per character. */
const CHAR_WIDTH = 7;
/** Extra width of a menu button's "▾" caret beside its icon. */
const MENU_BUTTON_EXTRA = 12;
/** Width of the divider between the pinned navigation and the other icons (with its margins). */
const DIVIDER_WIDTH = 5;
/** Gap the overflow menu keeps to the window's top, right and bottom edges. */
const MENU_EDGE_PADDING = 8;

/** Props for {@link FileBrowserActions}. */
export interface FileBrowserActionsProps {
  /** Every action, in display order. */
  actions: FileBrowserAction[];
  /** Accessible name and tooltip of the overflow trigger. */
  overflowLabel?: string;
  /**
   * The folder the actions act on: named in a muted first line of the "…"
   * menu, its full path as the tooltip (#5832).
   */
  folder?: string;
  /**
   * A muted line under the folder's name that says why some entries are
   * disabled, e.g. a folder whose path is not valid UTF-8 (#7852).
   */
  note?: string | null;
  /**
   * Test-id prefix of the row, its "…" trigger and its menu (default
   * `file-browser`): a transfer pane names its own (#8315).
   */
  testIdPrefix?: string;
  /** Accessible name of the row (default "File actions"). */
  toolbarLabel?: string;
}

/**
 * The file browser's action row (#5520): the few most-used actions as icon
 * buttons, everything else in one "…" overflow menu of labelled entries. As the
 * sidebar narrows, the lowest-priority inline actions move into the menu too,
 * so the row never wraps or clips. Width comes from a `ResizeObserver` on the
 * full-width row, so the decision never feeds back into the width it reads.
 */
export function FileBrowserActions({
  actions,
  overflowLabel = "More actions",
  folder,
  note,
  testIdPrefix = "file-browser",
  toolbarLabel = "File actions",
}: FileBrowserActionsProps): React.ReactElement {
  const [observeRow, width] = useElementWidth<HTMLDivElement>();
  const rowRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const setRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      rowRef.current = node;
      observeRow(node);
    },
    [observeRow]
  );
  const [metrics, setMetrics] = useState({ iconWidth: FALLBACK_ICON_WIDTH, gap: FALLBACK_GAP });
  // Left edge of the row when the menu opened: the menu never reaches left of
  // it, so at the minimum sidebar width it cannot spill over the activity bar
  // (#5624). A menu wider than the room left of the "…" grows to the right.
  const [menuLeft, setMenuLeft] = useState(0);
  const onMenuOpenChange = useCallback((open: boolean) => {
    if (open)
      setMenuLeft(Math.max(0, Math.round(rowRef.current?.getBoundingClientRect().left ?? 0)));
  }, []);

  useLayoutEffect(() => {
    // Layout px, the units of the row width it is fitted into (#8738).
    const measured = triggerRef.current ? layoutRectOf(triggerRef.current).width : 0;
    const gapValue = rowRef.current ? parseFloat(getComputedStyle(rowRef.current).columnGap) : NaN;
    const next = {
      iconWidth: measured > 0 ? measured : FALLBACK_ICON_WIDTH,
      gap: Number.isFinite(gapValue) ? gapValue : FALLBACK_GAP,
    };
    setMetrics((prev) =>
      prev.iconWidth === next.iconWidth && prev.gap === next.gap ? prev : next
    );
  }, [width]);

  // Inline candidates, most important first: pinned ones, then by priority.
  const candidates = actions
    .filter((a) => a.inline !== undefined && a.menuNode === undefined)
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || a.inline! - b.inline!);
  const fit = fitInlineActions({
    available: width,
    widths: candidates.map(
      (a, i) =>
        metrics.iconWidth +
        (a.inlineText ? a.inlineText.length * CHAR_WIDTH : 0) +
        (a.children ? MENU_BUTTON_EXTRA : 0) +
        // The first unpinned icon brings the divider (and its gap) along.
        (!a.pinned && (i === 0 || candidates[i - 1].pinned) ? DIVIDER_WIDTH + metrics.gap : 0)
    ),
    pinned: candidates.filter((a) => a.pinned).length,
    triggerWidth: metrics.iconWidth,
    gap: metrics.gap,
  });
  const inlineIds = new Set(candidates.slice(0, fit).map((a) => a.id));
  const inline = actions.filter((a) => inlineIds.has(a.id));
  const collapsed = actions.filter((a) => a.inline !== undefined && !inlineIds.has(a.id));
  const menuOnly = actions.filter((a) => a.inline === undefined || a.menuNode !== undefined);

  // The menu: collapsed inline actions first, then each section in turn.
  const sections: Array<{ label?: string; actions: FileBrowserAction[] }> = [
    { actions: collapsed },
    ...GROUP_ORDER.map((g) => ({
      label: GROUP_LABELS[g],
      actions: menuOnly.filter((a) => a.group === g),
    })),
  ].filter((s) => s.actions.length > 0);

  return (
    <div
      ref={setRowRef}
      className="file-browser__actions"
      role="toolbar"
      aria-label={toolbarLabel}
      data-testid={`${testIdPrefix}-actions`}
      data-inline-count={inline.length}
    >
      {inline.map((action, i) => (
        <Fragment key={action.id}>
          {!action.pinned && (i === 0 || inline[i - 1].pinned) && (
            <span className="file-browser__actions-divider" aria-hidden="true" />
          )}
          {action.children ? (
            <InlineMenuButton action={action} />
          ) : (
            <InlineActionButton action={action} />
          )}
        </Fragment>
      ))}
      <span className="file-browser__actions-spacer" aria-hidden="true" />
      <DropdownMenuRoot onOpenChange={onMenuOpenChange}>
        <Tooltip content={overflowLabel} side="top">
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              variant="ghost"
              size="sm"
              iconOnly
              icon={<MoreHorizontal size={ICON_SIZE.sm} />}
              aria-label={overflowLabel}
              className="file-browser__actions-overflow"
              data-testid={`${testIdPrefix}-more-actions`}
            />
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent
          align="end"
          sideOffset={4}
          collisionPadding={{
            left: menuLeft,
            top: MENU_EDGE_PADDING,
            right: MENU_EDGE_PADDING,
            bottom: MENU_EDGE_PADDING,
          }}
          data-collision-left={menuLeft}
          onCloseAutoFocus={keepFieldFocus}
          data-testid={`${testIdPrefix}-more-menu`}
        >
          {folder && (
            // The folder's full path, beside the line (#9874); the line's own
            // name needs no second tooltip.
            <Tooltip content={folder} side="right" placeAt={rowTooltipPlacement} closeOnLeave>
              <MenuLabel
                className="file-browser__menu-folder"
                data-path={folder}
                data-testid={`${testIdPrefix}-more-menu-folder`}
              >
                <Folder size={ICON_SIZE.sm} aria-hidden="true" />
                <span className="file-browser__menu-folder-name">
                  <CutName text={getBasename(folder)} />
                </span>
              </MenuLabel>
            </Tooltip>
          )}
          {note && (
            <>
              {folder && <MenuSeparator />}
              <MenuLabel
                className="ui-menu__label--note"
                data-testid={`${testIdPrefix}-more-menu-note`}
              >
                {note}
              </MenuLabel>
            </>
          )}
          {sections.map((section, i) => (
            <Fragment key={section.actions[0].id}>
              {(i > 0 || folder || note) && <MenuSeparator />}
              {section.label ? (
                <MenuGroup aria-label={section.label}>
                  <MenuLabel
                    data-testid={`${testIdPrefix}-menu-section-${section.label.toLowerCase()}`}
                  >
                    {section.label}
                  </MenuLabel>
                  {section.actions.map((action) => (
                    <ActionMenuEntry key={action.id} action={action} />
                  ))}
                </MenuGroup>
              ) : (
                section.actions.map((action) => <ActionMenuEntry key={action.id} action={action} />)
              )}
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </div>
  );
}

/**
 * One plain inline action: an icon button with a tooltip. Off with a reason
 * (#9874, Upload while the session is down), it stays focusable and its
 * tooltip says why, as its "…" menu entry does (#9283); off without one
 * (Back with no history) it is plainly disabled.
 */
function InlineActionButton({ action }: { action: FileBrowserAction }) {
  const reason = action.disabled ? (action.disabledReason ?? null) : null;
  return (
    <Button
      variant="ghost"
      size="sm"
      iconOnly={!action.inlineText}
      icon={action.icon}
      onClick={action.onClick}
      disabled={action.disabled}
      disabledReason={reason}
      tooltip={action.tooltip ?? action.label}
      tooltipSide="top"
      aria-label={action.label}
      aria-pressed={action.checked}
      aria-busy={action.busy}
      data-testid={action.testId}
      data-icon={action.iconName}
    >
      {action.inlineText}
    </Button>
  );
}
