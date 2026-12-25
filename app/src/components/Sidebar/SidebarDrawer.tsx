import { useEffect, useRef } from "react";
import { useAppStore } from "@/store/appStore";
import { modalIsOpen } from "@/services/frameFocus";
import { focusSidebarWhenShown } from "@/services/sidebarFocus";
import { Sidebar } from "./Sidebar";
import "./SidebarDrawer.css";

/**
 * What opens and closes the drawer itself, so a pointer press on it is not a
 * click outside: the activity bar and the toolbar's sidebar toggle.
 */
const DRAWER_TOGGLES = "[data-testid='activity-bar'], [data-testid='terminal-view-toggle-sidebar']";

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
 * again closes it, and so do Escape and a click outside it. Focus moves into
 * it as it opens; Escape returns focus to what opened it. Neither the user's
 * `sidebarCollapsed` nor their width is written.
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

    window.addEventListener("keydown", onKeyDownFirst, true);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDownFirst, true);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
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
