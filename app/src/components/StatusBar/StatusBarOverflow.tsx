import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { AppWindow } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { rectToLayoutScale, toLayoutPx } from "@/utils/interfaceZoom";
import { Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { HiddenStatusItem, ShownGroupedItem } from "./StatusBarLayout";
import { StatusBarName } from "./StatusBarLabel";
import { overflowPanelPosition } from "./overflowPanelPosition";
import { StatusBarTip } from "./StatusBarTip";

/** Props for {@link StatusBarOverflowButton}. */
export interface StatusBarOverflowButtonProps {
  hidden: HiddenStatusItem[];
  open: boolean;
  panelId: string;
  onToggle(): void;
  buttonRef: React.RefObject<HTMLButtonElement>;
}

/** "More: Services, Agents" — what "+N" holds. */
export function overflowLabel(hidden: HiddenStatusItem[]): string {
  const warnings = hidden.filter((item) => item.warning).length;
  const needs = warnings > 0 ? ` (${warnings} need${warnings === 1 ? "s" : ""} attention)` : "";
  return `${hidden.length} more status item${hidden.length === 1 ? "" : "s"}${needs}: ${hidden
    .map((item) => item.label)
    .join(", ")}`;
}

/**
 * The "N more" button at the end of the bar's left side (#6390, #7484): how
 * many items the bar had no room for. It opens the popover that lists them.
 */
export function StatusBarOverflowButton({
  hidden,
  open,
  panelId,
  onToggle,
  buttonRef,
}: StatusBarOverflowButtonProps) {
  if (hidden.length === 0) return null;
  const label = overflowLabel(hidden);
  // A warning behind "+N" tints it and adds a "!" (#6390).
  const warning = hidden.some((item) => item.warning);
  return (
    <Tooltip content={label} side="top">
      <button
        ref={buttonRef}
        type="button"
        className={`status-bar__item status-bar__item--interactive status-bar__overflow${
          warning ? " status-bar__item--warning" : ""
        }`}
        data-warning={warning ? "true" : undefined}
        aria-label={label}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={panelId}
        data-testid="status-bar-overflow"
        onClick={onToggle}
      >
        {/* Says what the number counts, like the tab bar's "2 more" (#7484). */}
        {hidden.length} more
        {warning && (
          <span className="status-bar__overflow-alert" aria-hidden="true">
            !
          </span>
        )}
      </button>
    </Tooltip>
  );
}

/** Props for {@link StatusBarOverflowPanel}. */
export interface StatusBarOverflowPanelProps {
  open: boolean;
  panelId: string;
  hasItems: boolean;
  onClose(focusButton: boolean): void;
  listRef: React.RefObject<HTMLDivElement>;
  /** The section for app and build items (the bar's right side). */
  appListRef: React.RefObject<HTMLDivElement>;
  /** The section for grouped items (a host's metrics), under their heading (#6415). */
  groupListRef: React.RefObject<HTMLDivElement>;
  /** What "+N" holds: names the grouped items' heading. */
  hidden: HiddenStatusItem[];
  /** Grouped items still in the bar, listed under their heading too (#6421). */
  shownInGroup?: ShownGroupedItem[];
  buttonRef: React.RefObject<HTMLButtonElement>;
}

/** What an item's node shows now, and whether it is in a warning state. */
function readShown(home: HTMLElement): { text: string; warning: boolean } {
  return {
    text: (home.textContent ?? "").trim(),
    warning: home.querySelector("[data-status-warning]") !== null,
  };
}

/**
 * A copy of a grouped item still in the bar (#6421): its text, kept current,
 * and "(shown in bar)". Not a control: the item itself is in the bar.
 */
function ShownInBarRow({ home }: { home: HTMLElement }) {
  const [shown, setShown] = useState(() => readShown(home));
  useLayoutEffect(() => {
    const read = () =>
      setShown((prev) => {
        const next = readShown(home);
        return prev.text === next.text && prev.warning === next.warning ? prev : next;
      });
    read();
    if (typeof MutationObserver === "undefined") return undefined;
    const observer = new MutationObserver(read);
    observer.observe(home, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-status-warning"],
    });
    return () => observer.disconnect();
  }, [home]);
  return (
    <div
      className={`status-bar__item status-bar__overflow-shown${
        shown.warning ? " status-bar__item--warning" : ""
      }`}
      data-testid="status-bar-overflow-shown"
    >
      {shown.text} <span className="status-bar__overflow-note">(shown in bar)</span>
    </div>
  );
}

/** Inside a menu or tooltip some item in the popover opened. */
function inPortaledLayer(target: Element): boolean {
  return target.closest("[data-radix-popper-content-wrapper], [role=menu], [role=dialog]") !== null;
}

/**
 * The popover above "+N" (#6390). It stays laid out while closed (only
 * invisible), so the items in it keep their size for the bar to measure; open,
 * each item shows whole, with its label and its own click and menu.
 */
export function StatusBarOverflowPanel({
  open,
  panelId,
  hasItems,
  onClose,
  listRef,
  appListRef,
  groupListRef,
  hidden,
  shownInGroup = [],
  buttonRef,
}: StatusBarOverflowPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const appHeadingId = useId();
  const [place, setPlace] = useState({ left: 0, caret: 0 });
  const heading = hidden.find((item) => item.group)?.group ?? null;
  // The host's numbers still in the bar are listed under its name too (#6421).
  const shownHere = heading ? shownInGroup.filter((item) => item.group === heading) : [];
  // Background sessions, services, plugins, agents and the build: the app's (#6421).
  const hasApp = hidden.some((item) => !item.group);

  useLayoutEffect(() => {
    if (!open) return;
    panelRef.current
      ?.querySelector<HTMLElement>(
        "button:not([disabled]), [href], [tabindex]:not([tabindex='-1'])"
      )
      ?.focus();
    // Above "+N", 8px inside the bar's edges, its caret on "+N" (#6415).
    const panel = panelRef.current;
    const button = buttonRef.current;
    const bar = panel?.offsetParent as HTMLElement | null;
    if (!panel || !button || !bar) return;
    const barBox = bar.getBoundingClientRect();
    const buttonBox = button.getBoundingClientRect();
    // Rects are viewport px; `left` is layout px, which the interface zoom
    // scales again (#8722, #8728).
    const scale = rectToLayoutScale();
    setPlace(
      overflowPanelPosition({
        buttonLeft: toLayoutPx(buttonBox.left - barBox.left, scale),
        buttonWidth: toLayoutPx(buttonBox.width, scale),
        panelWidth: Math.ceil(toLayoutPx(panel.getBoundingClientRect().width, scale)),
        barWidth: Math.floor(toLayoutPx(barBox.width, scale)),
      })
    );
  }, [open, buttonRef, hidden]);

  useEffect(() => {
    if (!open) return undefined;
    const panel = panelRef.current;
    // Native listeners: the items are portaled in, so React events from them
    // bubble to their own components, not to this panel.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // A menu opened from an item closes first, on its own Escape.
      const target = event.target as Element | null;
      if (target && inPortaledLayer(target)) return;
      onClose(true);
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target || panel?.contains(target) || buttonRef.current?.contains(target)) return;
      if (inPortaledLayer(target)) return;
      onClose(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [open, onClose, buttonRef]);

  return (
    <div
      ref={panelRef}
      id={panelId}
      role="group"
      aria-label="More status items"
      className="status-bar__overflow-panel"
      data-open={open && hasItems ? "true" : "false"}
      data-testid="status-bar-overflow-panel"
      style={{ left: place.left }}
    >
      {/* A host's metrics under the host's name (#6415), apart from the
          app's items below; the ones still in the bar first (#6421). */}
      <div
        role="group"
        aria-labelledby={headingId}
        className="status-bar__overflow-group"
        data-testid="status-bar-overflow-host"
        hidden={!heading}
      >
        <StatusBarTip content={heading ?? undefined}>
          <div
            id={headingId}
            className="status-bar__overflow-heading"
            data-testid="status-bar-overflow-host-heading"
          >
            <MEANING_ICONS.hostStats size={ICON_SIZE.xs} aria-hidden />
            <StatusBarName text={heading ?? ""} host />
          </div>
        </StatusBarTip>
        <div className="status-bar__overflow-list">
          {shownHere.map((item) => (
            <ShownInBarRow key={item.id} home={item.home} />
          ))}
        </div>
        <div ref={groupListRef} className="status-bar__overflow-list" />
      </div>
      {/* The app's own items (#6421): background sessions, services, plugins,
          agents, then the build (update / branch chip). */}
      <div
        role="group"
        aria-labelledby={appHeadingId}
        className="status-bar__overflow-group"
        data-testid="status-bar-overflow-app-group"
        hidden={!hasApp}
      >
        <div
          id={appHeadingId}
          className="status-bar__overflow-heading"
          data-testid="status-bar-overflow-app-heading"
        >
          <AppWindow size={ICON_SIZE.xs} aria-hidden />
          App
        </div>
        <div ref={listRef} className="status-bar__overflow-list" />
        <div
          ref={appListRef}
          className="status-bar__overflow-list status-bar__overflow-app"
          data-testid="status-bar-overflow-app"
        />
      </div>
      <span
        className="status-bar__overflow-caret"
        aria-hidden="true"
        style={{ left: place.caret }}
      />
    </div>
  );
}

/** Open state of the "+N" popover, with a stable id for aria-controls. */
export function useOverflowPopover(hasItems: boolean, buttonRef: React.RefObject<HTMLElement>) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  // Nothing left to list: the popover closes.
  useEffect(() => {
    if (!hasItems) setOpen(false);
  }, [hasItems]);
  const onClose = React.useCallback(
    (focusButton: boolean) => {
      setOpen(false);
      if (focusButton) buttonRef.current?.focus();
    },
    [buttonRef]
  );
  const onToggle = React.useCallback(() => setOpen((was) => !was), []);
  return { panelId, open: open && hasItems, onClose, onToggle };
}
