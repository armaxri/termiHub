/**
 * F6 / Shift+F6 landmark cycling (#4773).
 *
 * Moves keyboard focus between the app shell's landmark regions — activity bar
 * (`<nav>`), sidebar (`<aside>`), terminal area (`<main>`) and status bar
 * (`<footer>`) — in a fixed order, wrapping around. A region that is not
 * rendered (hidden activity bar or status bar, collapsed sidebar) or holds
 * nothing focusable is skipped.
 *
 * Between the terminal area and the status bar sit the transient regions
 * (#6596): the bottom-banner notices and the Transfers panel, in screen order.
 * They are visited only while they are on screen, so a keyboard user reaches a
 * failed transfer's Retry without a detour through the status bar.
 *
 * The floating notices (#7172) — the update popup and the restore-safety notice —
 * follow the bottom banners. They sit in the dialog layer after the status bar
 * in the DOM, so without their own entries F6 never reached them. Each enters
 * on its primary action (else its first control).
 *
 * The toast stack (#8590) follows them: while a toast shows, F6 enters it on
 * the newest toast's action (else its first control), and Escape inside it
 * returns focus to where it came from (`ToastProvider`).
 *
 * The regions are resolved from the live DOM rather than store state so the
 * cycle always matches what is actually on screen, whichever side the activity
 * bar and sidebar are docked on.
 */
import { useAppStore, getActiveTab } from "@/store/appStore";
import { getActivePanelId } from "@/store/layoutSelectors";

/** Identifiers of the shell landmark regions, in cycle order. */
export type LandmarkRegion =
  | "activity-bar"
  | "sidebar"
  | "terminal"
  | "notices"
  | "update-notice"
  | "restore-notice"
  | "toasts"
  | "transfers"
  | "status-bar";

/** The landmark regions in F6 order, each with the selector of its root element. */
export const LANDMARK_REGIONS: readonly { region: LandmarkRegion; selector: string }[] = [
  { region: "activity-bar", selector: "nav.activity-bar" },
  { region: "sidebar", selector: "aside.sidebar" },
  { region: "terminal", selector: "main.terminal-view" },
  // Transient: named only while a banner shows (BottomBannerRegion).
  { region: "notices", selector: ".bottom-banners[role='region']" },
  // Transient floating notices (#7172): rendered only while they show.
  { region: "update-notice", selector: ".update-notification[role='region']" },
  { region: "restore-notice", selector: ".restore-safety[role='region']" },
  // Transient (#8590): the toast hub's wrapper is always mounted, but holds a
  // control only while a toast (or its "N more" row) shows.
  { region: "toasts", selector: "[data-testid='toast-region']" },
  // Transient: rendered only while the Transfers panel is open (TransferQueue).
  { region: "transfers", selector: "section.transfer-queue" },
  { region: "status-bar", selector: "footer.status-bar" },
];

/** Elements that can take keyboard focus. */
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']",
].join(",");

/** Whether `el` sits inside a subtree that is hidden from interaction. */
function isInertOrHidden(el: Element): boolean {
  return el.closest("[hidden], [inert], [aria-hidden='true']") !== null;
}

/** Focusable descendants of `root`, in document order, excluding hidden ones. */
function focusableWithin(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !isInertOrHidden(el)
  );
}

/**
 * Try each candidate in turn and keep the first that actually receives focus.
 * An element inside a `display: none` subtree (an inactive tab group) silently
 * refuses focus in a real browser, so the check keeps us from landing nowhere.
 */
function focusFirst(candidates: (HTMLElement | null | undefined)[]): boolean {
  for (const el of candidates) {
    if (!el) continue;
    el.focus();
    if (document.activeElement === el) return true;
  }
  return false;
}

/** Ask the active terminal (if the active tab is one) to take focus. */
function focusActiveTerminal(main: Element): boolean {
  const tab = getActiveTab(useAppStore.getState());
  if (!tab || tab.contentType !== "terminal") return false;
  window.dispatchEvent(new CustomEvent("termihub:focus-terminal", { detail: { tabId: tab.id } }));
  const active = document.activeElement;
  return active !== null && main.contains(active);
}

/** Focus the sensible entry point of the terminal area. */
function focusTerminalRegion(main: Element): boolean {
  if (focusActiveTerminal(main)) return true;
  const panelId = getActivePanelId();
  const activePanel = panelId
    ? Array.from(main.querySelectorAll("[data-testid^='panel-content-']")).find(
        (el) => el.getAttribute("data-testid") === `panel-content-${panelId}`
      )
    : undefined;
  const selectedTab = "[role='tab'][aria-selected='true']";
  // A panel left with no tabs offers its empty-state next steps (#6593).
  const emptyState = (activePanel ?? main).querySelector(".split-view__empty-panel");
  return focusFirst([
    activePanel?.querySelector<HTMLElement>(selectedTab),
    ...(activePanel && emptyState ? focusableWithin(emptyState) : []),
    main.querySelector<HTMLElement>(`.split-view-group--active ${selectedTab}`),
    main.querySelector<HTMLElement>(selectedTab),
    ...(emptyState ? focusableWithin(emptyState) : []),
    ...focusableWithin(main),
  ]);
}

/**
 * Focus the Transfers panel's entry point (#6596): the first failed transfer's
 * Retry — the action a keyboard user most likely came for — else the first
 * control in the list, else the panel's first control (Minimize).
 */
function focusTransfersRegion(root: Element): boolean {
  const retry = Array.from(
    root.querySelectorAll<HTMLElement>("[data-testid='transfer-retry']")
  ).filter((el) => !isInertOrHidden(el));
  const list = root.querySelector(".transfer-queue__list");
  return focusFirst([...retry, ...(list ? focusableWithin(list) : []), ...focusableWithin(root)]);
}

/**
 * Focus a floating notice's entry point (#7172): the control marked
 * `data-landmark-entry`, else its enabled primary button, else its first
 * control — never the Dismiss "×" ahead of the action the notice is about.
 */
function focusNoticeRegion(root: Element): boolean {
  const entry = Array.from(
    root.querySelectorAll<HTMLElement>(
      "[data-landmark-entry]:not([disabled]), .ui-btn--primary:not([disabled])"
    )
  ).filter((el) => !isInertOrHidden(el));
  return focusFirst([...entry, ...focusableWithin(root)]);
}

/** A toast sonner is still showing: not held back past the stack's capacity, not leaving. */
const SHOWN_TOAST = "[data-sonner-toast]:not([data-visible='false']):not([data-removed='true'])";

/**
 * Focus the toast stack's entry point (#8590): the newest toast's action
 * (sonner lists the newest first), else the first control of a showing toast
 * (its close button), else the stack's "N more" row.
 *
 * Focus is dropped before it lands, so it arrives from nowhere: sonner sends
 * focus back to where it came from whenever focus leaves the list, which would
 * pull the next F6 straight back out of the region it moved to. Escape still
 * returns there — `ToastProvider` remembers the last focus outside the stack.
 */
function focusToastRegion(root: Element): boolean {
  const toasts = Array.from(root.querySelectorAll(SHOWN_TOAST)).filter(
    (el) => !isInertOrHidden(el)
  );
  const candidates = [
    ...toasts.flatMap((t) =>
      Array.from(t.querySelectorAll<HTMLElement>("[data-action]:not([disabled])"))
    ),
    ...toasts.flatMap(focusableWithin),
    ...focusableWithin(root).filter((el) => el.closest("[data-sonner-toast]") === null),
  ];
  if (candidates.length === 0) return false;
  const active = document.activeElement;
  if (active instanceof HTMLElement && !root.contains(active)) active.blur();
  return focusFirst(candidates);
}

/**
 * Move focus to the sensible entry point of `region`: the active activity-bar
 * item, the sidebar's first control, the active terminal (or the active tab),
 * a notice's first action, a floating notice's primary action, the newest
 * toast's action, a failed transfer's Retry (else the first transfer control),
 * or the first status-bar control. Returns whether focus landed in the region.
 */
export function focusLandmarkRegion(region: LandmarkRegion, root: Element): boolean {
  switch (region) {
    case "activity-bar":
      return focusFirst([
        root.querySelector<HTMLElement>(".activity-bar__item--active"),
        ...focusableWithin(root),
      ]);
    case "terminal":
      return focusTerminalRegion(root);
    case "transfers":
      return focusTransfersRegion(root);
    case "update-notice":
    case "restore-notice":
      return focusNoticeRegion(root);
    case "toasts":
      return focusToastRegion(root);
    case "sidebar":
    case "notices":
    case "status-bar":
      return focusFirst(focusableWithin(root));
  }
}

/** The landmark regions currently rendered, in cycle order. */
function renderedRegions(): { region: LandmarkRegion; root: Element }[] {
  const out: { region: LandmarkRegion; root: Element }[] = [];
  for (const { region, selector } of LANDMARK_REGIONS) {
    const root = document.querySelector(selector);
    if (root && !isInertOrHidden(root)) out.push({ region, root });
  }
  return out;
}

/**
 * Whether focus is inside a modal surface (dialog, overlay, menu). F6 must not
 * pull focus out of a modal, which owns its own focus trap.
 */
function focusIsInModal(): boolean {
  const active = document.activeElement;
  if (!active || active === document.body) return false;
  return active.closest("[role='dialog'], [role='alertdialog'], [aria-modal='true']") !== null;
}

/**
 * Move focus to the next (`1`) or previous (`-1`) landmark region, wrapping
 * around and skipping regions that are absent or have nothing focusable.
 * From outside every region, forward starts at the first region and backward
 * at the last. Returns the region focus landed in, or `null` when nothing moved.
 */
export function cycleLandmarkFocus(delta: 1 | -1): LandmarkRegion | null {
  if (focusIsInModal()) return null;
  const regions = renderedRegions();
  if (regions.length === 0) return null;

  const active = document.activeElement;
  const currentIdx = active ? regions.findIndex(({ root }) => root.contains(active)) : -1;
  const n = regions.length;
  const startIdx = currentIdx === -1 ? (delta === 1 ? n - 1 : 0) : currentIdx;

  for (let step = 1; step <= n; step++) {
    const idx = (((startIdx + delta * step) % n) + n) % n;
    if (idx === currentIdx) break;
    const { region, root } = regions[idx];
    if (focusLandmarkRegion(region, root)) return region;
  }
  return null;
}
