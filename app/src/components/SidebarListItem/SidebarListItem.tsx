import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { BreakableToken } from "../ui/BreakableToken";
import { InlineRenameInput, type InlineRenameInputProps } from "../ui/InlineRenameInput";
import { StatusDot } from "../ui/StatusDot";
import { rowActionsClassName, rowClassName } from "../ui/rowState";
import { Tooltip } from "../ui/Tooltip";
import { MiddleCutText, TruncatedText } from "../ui/TruncatedText";
import {
  MIDDLE_TRUNCATION_TAIL_CHARS,
  splitNameForMiddleTruncation,
} from "@/utils/middleTruncation";
import { rowTooltipDescription } from "./rowTooltip";
import type { StatusTone } from "../ui/StatusDot";
import { withReorderProps, type ReorderRow } from "@/hooks/useListReorder";
import "./SidebarListItem.css";

/**
 * @deprecated The sidebar status dot was promoted to the shared {@link StatusDot}
 * primitive in `app/src/components/ui/`. Import `StatusDot` from
 * `@/components/ui` for new call sites; these aliases keep existing sidebar rows
 * working.
 */
export type SidebarStatusTone = StatusTone;
/** @deprecated Alias of {@link StatusDot}. See {@link SidebarStatusTone}. */
export const SidebarStatusDot = StatusDot;

/**
 * Props for the shared {@link SidebarListItem} shell. Extends the native `div`
 * attributes, so extra props (including `onDoubleClick` and the props/ref a
 * Radix `*.Trigger asChild` injects) are forwarded to the row container.
 */
export interface SidebarListItemProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Primary label for the row. */
  name: React.ReactNode;
  /** Test hook for the name element. */
  nameTestId?: string;
  /**
   * Tooltip for a cut name; defaults to `name`. Use when the visible name is a
   * shortened form of something longer (a URL shown without its scheme).
   */
  nameTooltip?: React.ReactNode;
  /**
   * The names the list's rows show (may include this one): a string name
   * sharing their start keeps the word where it parts from them, so
   * `Kube…production cluster` and `Kube…staging cluster` stay apart (#6461).
   */
  nameSiblings?: readonly string[];
  /**
   * Action controls (compose from the shared Button primitive). Revealed on
   * hover/focus as an overlay on the row's trailing edge, so while hidden they
   * reserve no width and the name gets the whole row (#4709). When the overlay
   * would leave no readable stub of the name (a narrow row with many actions),
   * they are revealed on a second line below the name instead (#4972).
   */
  actions: React.ReactNode;
  /**
   * The row's run control (#5852): a tunnel's or service's Start / Stop, a
   * macro's Play. Always visible on the row's trailing edge, so the list's main
   * task never depends on hover discovery. With it, `actions` become a group
   * revealed on hover/focus that overlays the name's tail just before it (on an
   * errored row they stay visible in the flow).
   */
  primaryAction?: React.ReactNode;
  /** Accessible name of the hover-revealed group when a `primaryAction` is set. */
  moreActionsLabel?: string;
  /** Test hook for that hover-revealed group. */
  moreActionsTestId?: string;
  /** Test hook for the always-visible run control's wrapper. */
  primaryActionTestId?: string;
  /**
   * With a `primaryAction`: keep the hover-revealed group an overlay on the
   * name's tail, never in the flow or on a second line, so the name's room
   * never changes as the group shows (the automation row, #6723). Off by
   * default: the group takes its room before the run control (#6853).
   */
  moreOverlaysName?: boolean;
  /** Optional leading status indicator (typically a {@link SidebarStatusDot}). */
  status?: React.ReactNode;
  /** Optional badge content shown next to the name (e.g. a protocol/type tag). */
  badge?: React.ReactNode;
  /** Test hook forwarded to the badge element. */
  badgeTestId?: string;
  /** After the name, before the actions: what kind of item it is, in a word. */
  nameSuffix?: React.ReactNode;
  /** Optional detail lines shown beneath the header. */
  details?: React.ReactNode;
  /**
   * A state that needs attention, in words (Failed, Cannot run): the first line
   * under the name, above the description, so a list cut short below the row's
   * first lines never hides it (#6431).
   */
  stateLine?: React.ReactNode;
  /** Test hook for the row container. */
  testId?: string;
  /** Apply the error modifier (keeps recovery actions visible). */
  error?: boolean;
  /**
   * The row is selected (#7905): the shared selection set from `ui/row.css`,
   * the same tint, bar and outline as a selected tree row. Visual only: set
   * `aria-selected` yourself where the row's role supports it.
   */
  selected?: boolean;
  /**
   * The row is the current one of its kind (the open workspace, #6523): sets
   * `aria-current`. Show it with a marker (an icon and a word, e.g. through
   * `nameSuffix`); it is never a second selection style (#7905).
   */
  active?: boolean;
  /**
   * The row was just saved from an editor (#7954): the shared just-saved wash
   * from `ui/row.css`, the same in every list and never a second selection
   * look. Sets `data-just-saved`. Drive it with `useJustSavedRow`.
   */
  justSaved?: boolean;
  /**
   * Keep the actions visible in the row's flow instead of revealing them on
   * hover/focus (#5612): for rows whose controls are the point of the list (a
   * schedule's enable switch). The name ellipsizes before them.
   */
  actionsVisible?: boolean;
  /**
   * The short description the user wrote for the item (#5757), shown muted
   * on one line under the name. Omitted, empty or blank: no line.
   */
  description?: string;
  /** Test hook for the description line. */
  descriptionTestId?: string;
  /**
   * The item's configuration and detail text (#5757): how it is launched,
   * what it targets, when it last ran, its tags. Rows show the name, the
   * description and markers that need attention; everything else goes here.
   * Shown in a tooltip on the name (under the full name), and set as the
   * row's accessible description so keyboard and screen-reader users reach it
   * too. Omitted or empty: the name keeps its clip-only tooltip.
   */
  tooltip?: readonly string[];
  /** Test hook for the tooltip content. */
  tooltipTestId?: string;
  /**
   * The row is being renamed in place (#7908): its name becomes this inline
   * field, and its actions step aside until the rename ends. From
   * `useInlineRename().fieldFor`.
   */
  rename?: InlineRenameInputProps;
  /**
   * The row's shared reorder wiring (#7906), from `useReorderRow`: the row
   * drags, takes its siblings' drops and shows the one reorder look. Omit in
   * a list without a user order.
   */
  reorder?: ReorderRow;
}

/**
 * How much of the name (in multiples of its font size) the hover overlay must
 * leave uncovered; with less, the actions move to a second line (#4972).
 */
export const NAME_STUB_EM = 4;

/**
 * The width the row's actions take when laid out on one line: their children
 * side by side plus the gaps and leading padding of the actions container.
 * Summed from the children so the result does not depend on whether the
 * container is currently an overlay or a full-width second line.
 */
function actionsWidth(actions: HTMLElement): number {
  const style = getComputedStyle(actions);
  const gap = parseFloat(style.columnGap) || 0;
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  const children = Array.from(actions.children) as HTMLElement[];
  const content = children.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0);
  return content + gap * Math.max(0, children.length - 1) + padding;
}

/**
 * The natural width of the name. A name cut in its middle (#6413) is a head
 * that shrinks and a fixed tail, so its own box never overflows: its width is
 * the head's content plus the tail's.
 */
function nameContentWidth(name: HTMLElement): number {
  const head = name.querySelector<HTMLElement>(".ui-truncate__head");
  const tail = name.querySelector<HTMLElement>(".ui-truncate__tail");
  if (!head || !tail) return name.scrollWidth;
  return head.scrollWidth + tail.getBoundingClientRect().width;
}

/** The room a run control keeps after the name: its width and the gap before it. */
function primaryRoom(header: HTMLElement): number {
  const primary = header.querySelector<HTMLElement>(".sidebar-list-item__primary");
  if (!primary) return 0;
  const gap = parseFloat(getComputedStyle(header).columnGap) || 0;
  return primary.getBoundingClientRect().width + gap;
}

/** The width of the kept tail of a name cut in its middle; 0 for any other name. */
function nameTailWidth(name: HTMLElement): number {
  return name.querySelector<HTMLElement>(".ui-truncate__tail")?.getBoundingClientRect().width ?? 0;
}

/**
 * Whether the hover overlay would cover the name down to less than a readable
 * stub (#4972): the name starts at `nameLeft` inside the header, and the
 * overlay takes `actions` px off the header's trailing edge. The stub is the
 * smaller of {@link NAME_STUB_EM} and the whole (short) name; a name cut in
 * its middle keeps its tail besides, so its head is never cut to nothing
 * (#6853).
 */
export function overlayCoversName(m: {
  header: number;
  nameLeft: number;
  nameContent: number;
  fontSize: number;
  actions: number;
  /** The kept tail of a name cut in its middle: the stub is read before it. */
  tail?: number;
}): boolean {
  if (m.header <= 0 || m.actions <= 0) return false;
  const stub = Math.min(m.nameContent, (m.tail ?? 0) + NAME_STUB_EM * m.fontSize);
  return m.nameLeft + stub + m.actions > m.header;
}

/** The custom property that carries the overlay's width to the stylesheet. */
export const OVERLAY_WIDTH_VAR = "--sidebar-list-item-overlay-width";

/**
 * Record on `header` how wide its hover-revealed actions overlay is (#6853).
 * On hover/focus the stylesheet keeps that width clear at the header's end,
 * so the name (and the kept tail of a middle-cut name) ends before the
 * actions instead of running on under them. The overlay keeps its layout
 * while hidden (opacity only), so the width is the same whether or not the
 * row is hovered.
 */
export function reserveOverlayWidth(header: HTMLElement): void {
  const overlay = header.querySelector<HTMLElement>(".sidebar-list-item__actions");
  const value = `${Math.ceil(overlay ? overlay.getBoundingClientRect().width : 0)}px`;
  if (header.style.getPropertyValue(OVERLAY_WIDTH_VAR) !== value) {
    header.style.setProperty(OVERLAY_WIDTH_VAR, value);
  }
}

/** Between a row and its tooltip, in px. */
const TOOLTIP_GAP = 6;

/** How far the tooltip of `name` has to keep off it to stand beside its row. */
function distanceToRowEnd(name: HTMLElement | null): number {
  const row = name?.closest(".sidebar-list-item");
  if (!name || !row) return TOOLTIP_GAP;
  const rest = row.getBoundingClientRect().right - name.getBoundingClientRect().right;
  return Math.max(0, rest) + TOOLTIP_GAP;
}

/**
 * The shared sidebar list-item shell: status dot / badge / name / actions /
 * details. Management sidebars (services and workspaces today; tunnels to
 * follow) compose from this so rows share one structure, hover behaviour, and
 * token'd styling rather than each hand-rolling a bespoke `*-item` block. The
 * shell owns the badge styling — pass badge content, not a class. Forwards its
 * ref and any extra `div` props so it can serve as a Radix
 * `ContextMenu.Trigger asChild`.
 */
export const SidebarListItem = React.forwardRef<HTMLDivElement, SidebarListItemProps>(
  function SidebarListItem(
    {
      name,
      nameTestId,
      nameTooltip,
      nameSiblings,
      actions,
      primaryAction,
      moreActionsLabel,
      moreActionsTestId,
      primaryActionTestId,
      moreOverlaysName = false,
      status,
      badge,
      badgeTestId,
      nameSuffix,
      details,
      stateLine,
      testId,
      className,
      error = false,
      selected = false,
      active = false,
      justSaved = false,
      actionsVisible = false,
      description,
      descriptionTestId,
      tooltip,
      tooltipTestId,
      rename,
      reorder,
      ...rest
    },
    ref
  ) {
    const setReorderNode = reorder?.setNodeRef;
    const rootRef = useCallback(
      (el: HTMLDivElement | null) => {
        setReorderNode?.(el);
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      },
      [setReorderNode, ref]
    );
    const headerRef = useRef<HTMLDivElement | null>(null);
    const nameRef = useRef<HTMLSpanElement | null>(null);
    const [tooltipOffset, setTooltipOffset] = useState(TOOLTIP_GAP);
    const [stacked, setStacked] = useState(false);
    const hasPrimary = primaryAction != null;
    const hasActions = actions != null || hasPrimary;
    // A run control keeps the actions in the header's flow, like `actionsVisible`.
    const inFlow = actionsVisible || hasPrimary;

    // Decide between the overlay and the second-line layout (#4972). Every
    // input is the same whether or not the row is hovered, so revealing the
    // actions never flips the decision (no flicker under the pointer).
    const measure = useCallback(() => {
      const header = headerRef.current;
      // The name's room gives way to the revealed overlay (#6853):
      // SidebarListItem.css reserves this width on hover/focus. (A run
      // control's group is revealed in the flow instead.)
      if (header && !hasPrimary) reserveOverlayWidth(header);
      // With a run control, the revealed group is what must fit beside the
      // name, after the run control's own room (#6853).
      const overlay = header?.querySelector<HTMLElement>(
        hasPrimary ? ".sidebar-list-item__more" : ".sidebar-list-item__actions"
      );
      const nameEl = header?.querySelector<HTMLElement>(".sidebar-list-item__name");
      const keepsRoom = (actionsVisible && !hasPrimary) || (hasPrimary && moreOverlaysName);
      if (!header || !overlay || !nameEl || error || keepsRoom) {
        setStacked(false);
        return;
      }
      setStacked(
        overlayCoversName({
          header: header.clientWidth - (hasPrimary ? primaryRoom(header) : 0),
          nameLeft: nameEl.offsetLeft,
          nameContent: nameContentWidth(nameEl),
          tail: nameTailWidth(nameEl),
          fontSize: parseFloat(getComputedStyle(nameEl).fontSize) || 0,
          actions: actionsWidth(overlay),
        })
      );
    }, [error, actionsVisible, hasPrimary, moreOverlaysName]);

    // Re-measure after every render: the action set changes with the row's
    // state (a running tunnel has more actions than a stopped one).
    useLayoutEffect(() => {
      measure();
    });

    // And whenever the row or its actions change size (sidebar resize).
    useLayoutEffect(() => {
      const header = headerRef.current;
      if (!header || !hasActions || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(() => measure());
      observer.observe(header);
      const actionsEl = header.querySelector(".sidebar-list-item__actions");
      if (actionsEl) observer.observe(actionsEl);
      const moreEl = header.querySelector(".sidebar-list-item__more");
      if (moreEl) observer.observe(moreEl);
      return () => observer.disconnect();
    }, [hasActions, measure]);

    const classes = [
      rowClassName({ selected, active, justSaved, reveal: hasActions, density: "list" }),
      "sidebar-list-item",
      error ? "sidebar-list-item--error" : "",
      inFlow ? "sidebar-list-item--actions-visible" : "",
      hasPrimary ? "sidebar-list-item--primary-action" : "",
      hasPrimary && moreOverlaysName ? "sidebar-list-item--more-overlay" : "",
      stacked ? "sidebar-list-item--stacked-actions" : "",
      status != null && status !== false ? "sidebar-list-item--with-status" : "",
      reorder?.className ?? "",
      className ?? "",
    ]
      .filter(Boolean)
      .join(" ");

    const tooltipLines = (tooltip ?? []).filter((line) => line.trim() !== "");
    const shownDescription = description?.trim() ? description.trim() : null;
    // A name loses its middle, never its distinguishing end (#6413).
    // Siblings only move where the tail starts, never whether there is one.
    const middleName = typeof name === "string" && splitNameForMiddleTruncation(name).tail !== "";
    const nameEl = rename ? (
      <InlineRenameInput {...rename} />
    ) : tooltipLines.length > 0 ? (
      <Tooltip
        // Beside the row: below it, the tooltip would lie on the next rows and
        // take their hover (#6063).
        side="right"
        align="start"
        sideOffset={tooltipOffset}
        onOpenChange={(open) => {
          if (open) setTooltipOffset(distanceToRowEnd(nameRef.current));
        }}
        data-testid={tooltipTestId}
        content={
          <span className="sidebar-list-item__tooltip">
            <span className="sidebar-list-item__tooltip-name">
              {/* A URL as its name wraps at its joints, inside the tooltip (#6493). */}
              {typeof (nameTooltip ?? name) === "string" ? (
                <BreakableToken text={(nameTooltip ?? name) as string} />
              ) : (
                (nameTooltip ?? name)
              )}
            </span>
            {tooltipLines.map((line, i) => (
              <BreakableToken className="sidebar-list-item__tooltip-line" key={i} text={line} />
            ))}
          </span>
        }
      >
        <span
          ref={nameRef}
          className={`sidebar-list-item__name ui-truncate${middleName ? " ui-truncate--middle" : ""}`}
          data-testid={nameTestId}
          // Its tooltip starts with the full name (#6413).
          data-full-text-tooltip=""
        >
          {middleName ? <MiddleCutText text={name as string} siblings={nameSiblings} /> : name}
        </span>
      </Tooltip>
    ) : (
      <TruncatedText
        className="sidebar-list-item__name"
        data-testid={nameTestId}
        tooltip={nameTooltip}
        keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS}
        siblings={nameSiblings}
      >
        {name}
      </TruncatedText>
    );

    return (
      <div
        ref={rootRef}
        className={classes}
        data-testid={testId}
        aria-description={rowTooltipDescription(tooltipLines)}
        aria-current={active ? "true" : undefined}
        data-just-saved={justSaved ? "true" : undefined}
        {...withReorderProps(reorder, rest)}
      >
        <div ref={headerRef} className="sidebar-list-item__header">
          {status}
          {badge != null && (
            <span className="sidebar-list-item__badge" data-testid={badgeTestId}>
              {badge}
            </span>
          )}
          {nameEl}
          {rename ? null : nameSuffix}
          {rename ? null : hasPrimary ? (
            <div className={`sidebar-list-item__actions ${rowActionsClassName({ pinned: true })}`}>
              <span className="sidebar-list-item__primary" data-testid={primaryActionTestId}>
                {primaryAction}
              </span>
              {actions != null && (
                <span
                  className={`sidebar-list-item__more ${rowActionsClassName({ pinned: error })}`}
                  role="group"
                  aria-label={moreActionsLabel}
                  data-testid={moreActionsTestId}
                >
                  {actions}
                </span>
              )}
            </div>
          ) : (
            actions != null && (
              <div
                className={`sidebar-list-item__actions ${rowActionsClassName({
                  pinned: error || actionsVisible,
                })}`}
              >
                {actions}
              </div>
            )
          )}
        </div>
        {(shownDescription || details || stateLine) && (
          <div className="sidebar-list-item__details">
            {stateLine}
            {shownDescription ? (
              <TruncatedText
                className="sidebar-list-item__description"
                data-testid={descriptionTestId}
              >
                {shownDescription}
              </TruncatedText>
            ) : null}
            {details}
          </div>
        )}
      </div>
    );
  }
);
