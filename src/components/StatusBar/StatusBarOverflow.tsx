import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Activity } from "lucide-react";
import { Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { HiddenStatusItem } from "./StatusBarLayout";
import { StatusBarName } from "./StatusBarLabel";
import { overflowPanelPosition } from "./overflowPanelPosition";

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
 * The "+N" button at the end of the bar's left side (#6390): how many items
 * the bar had no room for. It opens the popover that lists them.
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
        +{hidden.length}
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
  buttonRef: React.RefObject<HTMLButtonElement>;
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
  buttonRef,
}: StatusBarOverflowPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const [place, setPlace] = useState({ left: 0, caret: 0 });
  const heading = hidden.find((item) => item.group)?.group ?? null;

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
    setPlace(
      overflowPanelPosition({
        buttonLeft: buttonBox.left - barBox.left,
        buttonWidth: buttonBox.width,
        panelWidth: Math.ceil(panel.getBoundingClientRect().width),
        barWidth: Math.floor(barBox.width),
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
          services, plugins and agents below. */}
      <div
        role="group"
        aria-labelledby={headingId}
        className="status-bar__overflow-group"
        data-testid="status-bar-overflow-host"
        hidden={!heading}
      >
        <div
          id={headingId}
          className="status-bar__overflow-heading"
          data-testid="status-bar-overflow-host-heading"
          title={heading ?? undefined}
        >
          <Activity size={ICON_SIZE.xs} aria-hidden />
          <StatusBarName text={heading ?? ""} host />
        </div>
        <div ref={groupListRef} className="status-bar__overflow-list" />
      </div>
      <div ref={listRef} className="status-bar__overflow-list" />
      {/* App and build information, apart from the status items. */}
      <div
        ref={appListRef}
        role="group"
        aria-label="App"
        className="status-bar__overflow-list status-bar__overflow-app"
        data-testid="status-bar-overflow-app"
      />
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
