/**
 * Focus recovery after the focused element is removed (#6593).
 *
 * Closing a panel or a tab, or hiding the sidebar, can unmount the element
 * that holds keyboard focus. The browser then drops focus on `<body>`: the
 * next Tab starts again at the top of the window and a screen reader says
 * nothing. One rule fixes every path at once — the shortcut, the toolbar, the
 * palette, the context menu, Delete on a tab and the confirm dialogs alike:
 *
 * **when the focused element is removed, focus goes to the closest sensible
 * survivor.**
 *
 * - Focus was in the sidebar → the activity-bar item of the view the sidebar
 *   shows now (the terminal area when the activity bar is hidden).
 * - Anywhere else (a terminal, a tab, a panel's toolbar, a dialog whose opener
 *   is gone) → the terminal area's entry point: the active terminal, else the
 *   active panel's selected tab, else the first control there (an empty
 *   panel's primary action).
 *
 * Focus only moves when it was actually lost (`document.activeElement` is the
 * body), and only after React's effects have run, so a dialog, another panel
 * or a component's own focus target keeps focus.
 */
import { focusLandmarkRegion } from "./landmarkFocus";
import { FOCUS_TERMINAL_AREA_EVENT } from "./noticeFocus";
import { isFocusLost } from "@/utils/focusGuard";
import { clock, type TimerHandle } from "@/utils/clock";

/** Attribute the terminal registry's parking node carries (hidden terminals). */
export const TERMINAL_PARKING_ATTR = "data-terminal-parking";

/** Where the element that held focus lived when it got focus. */
export interface FocusOrigin {
  /** `sidebar` when focus was inside the sidebar landmark. */
  region: "sidebar" | "other";
  /** The sidebar view shown at the time (the aside's `data-view`). */
  sidebarView: string | null;
}

/** Classify `el` by the landmark it sits in. */
export function focusOriginOf(el: Element): FocusOrigin {
  const aside = el.closest("aside.sidebar");
  return aside
    ? { region: "sidebar", sidebarView: aside.getAttribute("data-view") }
    : { region: "other", sidebarView: null };
}

/** Focus `el` and report whether it took focus. */
function tryFocus(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  el.focus();
  return document.activeElement === el;
}

/** The activity-bar item for sidebar view `view`, if the activity bar shows it. */
function activityBarItemFor(view: string | null): HTMLElement | null {
  const nav = document.querySelector("nav.activity-bar");
  if (!nav || !view) return null;
  return (
    Array.from(nav.querySelectorAll<HTMLElement>("[data-view]")).find(
      (el) => el.getAttribute("data-view") === view
    ) ?? null
  );
}

/**
 * The sidebar view to return focus to: the one the sidebar shows now. A view
 * switch removes the old view's content, and focus on the old view's item left
 * its ring there beside the newly active item (#7473). Falls back to the view
 * at focus time when the sidebar is gone (hidden).
 */
function sidebarViewNow(origin: FocusOrigin): string | null {
  return document.querySelector("aside.sidebar")?.getAttribute("data-view") ?? origin.sidebarView;
}

/**
 * Move focus to the closest sensible survivor of a removal that came from
 * `origin`. Does nothing when focus is not lost. Returns whether focus moved.
 */
export function recoverLostFocus(origin: FocusOrigin): boolean {
  if (!isFocusLost()) return false;
  if (origin.region === "sidebar" && tryFocus(activityBarItemFor(sidebarViewNow(origin)))) {
    return true;
  }
  const main = document.querySelector("main.terminal-view");
  return main ? focusLandmarkRegion("terminal", main) : false;
}

/**
 * A list's roving row (#10019): the one row of a roving-tabindex tree or
 * listbox that holds `tabIndex` 0, the row the list last had focus on.
 */
export const ROVING_ROW_SELECTOR = [
  '[role="treeitem"][tabindex="0"]',
  '[role="option"][tabindex="0"]',
  '[role="row"][tabindex="0"]',
].join(", ");

/**
 * The closest ancestor of `el` that holds a list's roving row, or `null`.
 * Stops at the sidebar, a panel section or a dialog, so the search never
 * wanders into a neighbouring list. Call it before `el` is removed: a control
 * above its list (the "3 selected · Clear" line) finds its own list this way.
 */
export function rovingRowScopeOf(el: Element): Element | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (node.querySelector(ROVING_ROW_SELECTOR)) return node;
    if (node.matches('aside.sidebar, section, [role="dialog"], body')) return null;
  }
  return null;
}

/**
 * Focus the roving row inside `scope` (#10019): where a keyboard user returns
 * to once the control they used on the list is gone. Returns whether a row
 * took focus; when none does, the removal falls through to
 * {@link recoverLostFocus}.
 */
export function focusRovingRowIn(scope: Element | null): boolean {
  if (!scope?.isConnected) return false;
  return tryFocus(scope.querySelector<HTMLElement>(ROVING_ROW_SELECTOR));
}

/** Whether `el` no longer stands where the user can reach it. */
function isGone(el: Element): boolean {
  return !el.isConnected || el.closest(`[${TERMINAL_PARKING_ATTR}]`) !== null;
}

/**
 * Run `fn` once the current commit's effects have run: after the next frame
 * plus one task, so a component that focuses its own target in an effect wins.
 */
function afterEffects(fn: () => void): () => void {
  let timer: TimerHandle | undefined;
  const raf =
    typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(() => {
          timer = clock.setTimeout(fn, 0);
        })
      : undefined;
  if (raf === undefined) timer = clock.setTimeout(fn, 0);
  return () => {
    if (raf !== undefined && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(raf);
    }
    clock.clearTimeout(timer);
  };
}

/**
 * Watch for the focused element being removed and recover focus (#6593).
 * Tracks the last focused element through `focusin`; a DOM mutation that
 * removes (or parks) it while focus sits on the body schedules a recovery.
 * Returns the teardown.
 */
export function installFocusRecovery(): () => void {
  let last: { el: Element; origin: FocusOrigin } | null = null;
  let cancelPending: (() => void) | null = null;

  const onFocusIn = (e: FocusEvent) => {
    const target = e.target;
    if (target instanceof Element && target !== document.body) {
      last = { el: target, origin: focusOriginOf(target) };
    }
  };

  const check = () => {
    if (cancelPending || !last || !isGone(last.el) || !isFocusLost()) return;
    const { origin } = last;
    cancelPending = afterEffects(() => {
      cancelPending = null;
      // Only once per removal: a later mutation must not pull focus again.
      if (last && isGone(last.el)) last = null;
      recoverLostFocus(origin);
    });
  };

  // A floating notice whose opener is gone hands focus to the terminal area
  // (`returnFocusFrom`, #8590).
  const onFocusTerminalArea = () => {
    const main = document.querySelector("main.terminal-view");
    if (main) focusLandmarkRegion("terminal", main);
  };

  document.addEventListener("focusin", onFocusIn);
  window.addEventListener(FOCUS_TERMINAL_AREA_EVENT, onFocusTerminalArea);
  const observer = new MutationObserver(check);
  observer.observe(document.body, { childList: true, subtree: true });

  return () => {
    document.removeEventListener("focusin", onFocusIn);
    window.removeEventListener(FOCUS_TERMINAL_AREA_EVENT, onFocusTerminalArea);
    observer.disconnect();
    cancelPending?.();
  };
}
