import { useEffect, useRef } from "react";
import { useAppStore, getActiveTab, getComposedLayout, type AppState } from "@/store/appStore";
import { findLeafByTab } from "@/utils/panelTree";
import { modalIsOpen } from "@/services/frameFocus";
import { focusSidebarWhenShown } from "@/services/sidebarFocus";
import { Sidebar } from "./Sidebar";
import "./SidebarDrawer.css";

/**
 * What opens and closes the drawer itself, so a pointer press on it is not a
 * click outside: the activity bar and the toolbar's sidebar toggle.
 */
const DRAWER_TOGGLES = "[data-testid='activity-bar'], [data-testid='terminal-view-toggle-sidebar']";

/**
 * Surfaces the drawer opens over itself — menus, dialogs, tooltips, listboxes.
 * Focus moving into one has not left the drawer, even when it renders outside it.
 */
const DRAWER_OWNED_SURFACES =
  "[role='menu'], [role='menubar'], [role='dialog'], [role='alertdialog'], [role='tooltip'], [role='listbox']";

/**
 * Whether focus moving to `target` leaves the drawer for the content it covers
 * (#9024). Focus going nowhere (a window losing focus, a removed element: no
 * target) is not a move out; nor is focus into the drawer's own menus and
 * dialogs, portaled outside the app root, or onto what opens and closes it.
 */
function focusLeftDrawer(drawer: HTMLElement | null, target: EventTarget | null): boolean {
  if (!drawer || !(target instanceof Element)) return false;
  if (drawer.contains(target)) return false;
  if (!target.closest(".app")) return false;
  return !target.closest(DRAWER_OWNED_SURFACES) && !target.closest(DRAWER_TOGGLES);
}

/** The active tab's id, or `null`: what a tab opened or activated changes. */
function activeTabId(state: AppState): string | null {
  return getActiveTab(state)?.id ?? null;
}

interface SidebarDrawerProps {
  /** The side the sidebar stands on; the drawer opens from there. */
  side: "left" | "right";
  /** The drawer's width in layout px. */
  width: number;
}

/**
 * The sidebar in a window too narrow for it beside the terminal (#8770): a
 * drawer that floats over the terminal instead of pushing it. It is the same
 * {@link Sidebar}, in a zero-width anchor where the sidebar stands in the row,
 * so it takes no width from the terminal.
 *
 * An activity-bar item opens it (the store's `setSidebarView`), the same item
 * again closes it, and so do Escape and a click outside it. Like any overlay,
 * it also closes when focus leaves it (F6, Tab) and when a tab is opened or
 * activated from it, so focus never lands on a terminal it covers (#9024).
 * Focus moves into it as it opens; Escape returns focus to what opened it.
 * Neither the user's `sidebarCollapsed` nor their width is written.
 */
export function SidebarDrawer({ side, width }: SidebarDrawerProps) {
  const open = useAppStore((s) => s.sidebarDrawerOpen);
  const closeSidebarDrawer = useAppStore((s) => s.closeSidebarDrawer);
  const drawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // What had focus as the drawer opened: the activity-bar item, which
    // focuses itself on a click (#7473), or the toolbar toggle.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    focusSidebarWhenShown();

    const returnFocus = () => {
      const { sidebarView } = useAppStore.getState();
      const target =
        opener && opener.isConnected && opener !== document.body
          ? opener
          : document.querySelector<HTMLElement>(
              `[data-testid='activity-bar'] .activity-bar__item[data-view='${sidebarView}']`
            );
      target?.focus({ preventScroll: true });
    };

    // A tooltip takes Escape for itself and marks it handled (Radix), and one
    // shows on the drawer's first control as focus moves in. Escape is still
    // the drawer's when a tooltip was all that handled it: noted before any
    // handler runs (window, capture phase).
    let tooltipShown = false;
    const onKeyDownFirst = (e: KeyboardEvent) => {
      if (e.key === "Escape") tooltipShown = document.querySelector("[role='tooltip']") !== null;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (e.defaultPrevented && !tooltipShown)) return;
      // A dialog or a menu open over the drawer takes Escape for itself.
      if (modalIsOpen() || document.querySelector("[role='menu']")) return;
      const hadFocus = drawerRef.current?.contains(document.activeElement) ?? false;
      closeSidebarDrawer();
      if (hadFocus || document.activeElement === document.body) returnFocus();
    };

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target || drawerRef.current?.contains(target)) return;
      // Portaled menus and dialogs render outside the app root: not outside the drawer.
      if (!target.closest(".app") || target.closest(DRAWER_TOGGLES)) return;
      closeSidebarDrawer();
    };

    // Focus leaving for the terminal or another region closes the drawer:
    // focus is then where F6, Tab or the action sent it (#9024). Only focus
    // leaving the drawer itself counts: a palette or menu handing
    // focus back elsewhere as the drawer opens is not the user leaving it.
    const onFocusOut = (e: FocusEvent) => {
      if (!(e.target instanceof Node) || !drawerRef.current?.contains(e.target)) return;
      if (focusLeftDrawer(drawerRef.current, e.relatedTarget)) closeSidebarDrawer();
    };

    // A tab opened or activated (a connection, a file, a run, a workspace)
    // goes under the drawer: close it. A tab closed from the drawer, which
    // activates a neighbour, is not one the user opened, so it stays.
    let shownTabId = activeTabId(useAppStore.getState());
    const unsubscribe = useAppStore.subscribe((state) => {
      const tabId = activeTabId(state);
      if (tabId === shownTabId) return;
      const previous = shownTabId;
      shownTabId = tabId;
      if (tabId === null) return;
      const previousRemoved =
        previous !== null && findLeafByTab(getComposedLayout(state).rootPanel, previous) === null;
      if (!previousRemoved) closeSidebarDrawer();
    });

    window.addEventListener("keydown", onKeyDownFirst, true);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      unsubscribe();
      window.removeEventListener("keydown", onKeyDownFirst, true);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, [open, closeSidebarDrawer]);

  return (
    <div
      className={`sidebar-drawer-anchor sidebar-drawer-anchor--${side}`}
      data-testid="sidebar-drawer-anchor"
    >
      {open && (
        <div ref={drawerRef} className="sidebar-drawer" data-testid="sidebar-drawer">
          <Sidebar width={width} />
        </div>
      )}
    </div>
  );
}
