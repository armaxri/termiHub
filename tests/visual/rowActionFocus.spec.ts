/**
 * #6853: a sidebar row's hover-revealed action, focused from the keyboard, never
 * draws its focus ring over the row's name, and the name never runs on under
 * the revealed actions. Each monitor, service and automation row in turn gets
 * keyboard focus on the action nearest its name (the first one revealed), each
 * connection row focus on itself (its Connect is not in the tab order), and the
 * shared layout audit checks the sidebar for text under a control or its ring. 800x600 at the minimum sidebar width, in
 * the dark theme and High contrast dark (a 3px ring).
 *
 * Automation rows are the exception by design (#6723): Edit and "…" lie on the
 * name's tail while the row is pointed at or focused, as on the Services rows,
 * so the name's room never changes. There the spec checks instead that the
 * overlay is opaque (no name text shows through it), that the focus ring is
 * drawn whole, and that the name's start stays readable (4+ characters).
 *
 * Connection rows (#8026): the name keeps a readable start (4+ characters) and
 * its whole kept tail before the first action shown beside it, as at rest.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts rowActionFocus --workers=1`.
 * The shots land in `test-results/screens/row-action-focus/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout, type LayoutIssue } from "./layoutAudit";
import { sizeSidebarToMin } from "./sidebarSize";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "row-action-focus");
const THEMES = ["dark", "high-contrast-dark"];

test.use({ viewport: { width: 800, height: 600 } });

/** The first action revealed beside the name: the leftmost of the overlay. */
const SHARED_ROW_ACTION =
  ".sidebar-list-item:not(.sidebar-list-item--primary-action) .sidebar-list-item__actions button, " +
  ".sidebar-list-item--primary-action .sidebar-list-item__more button";

const SIDEBARS = [
  // A connection row's Connect is not in the tab order: the row itself takes
  // keyboard focus and reveals Connect beside its name (#6632).
  { view: "connections", rows: "[data-testid^=connection-item-]", action: "self" },
  { view: "network-tools", rows: "[data-testid^=monitor-row-]", action: SHARED_ROW_ACTION },
  { view: "services", rows: ".service-row", action: SHARED_ROW_ACTION },
  { view: "automations", rows: "[data-testid^=automation-item-]", action: SHARED_ROW_ACTION },
] as const;

/** A text-overlap of an automation row's name with its own overlaid Edit or "…" (#6723). */
const AUTOMATION_OVERLAY = (issue: LayoutIssue): boolean =>
  issue.kind === "text-overlap" &&
  /overlaps \[data-testid=automation-(more|more-group|edit)-[^\]]+\]/.test(issue.detail);

/** What the focused automation row's overlay leaves of its name (#6723). */
interface OverlayCheck {
  /** Problems found, empty when the overlay is opaque and the ring whole. */
  problems: string[];
  /** Characters of the name visible before the overlay. */
  readable: number;
  /** The row's name, as rendered. */
  name: string;
}

/**
 * Runs in the browser: for the row holding the focused action, check its
 * overlaid Edit and "…" hide the name's tail behind an opaque surface, the focus
 * ring is not clipped, and count the name's characters shown before them.
 */
function checkAutomationOverlay(): OverlayCheck {
  const problems: string[] = [];
  const focused = document.activeElement as HTMLElement | null;
  const row = focused?.closest<HTMLElement>("[data-testid^=automation-item-]");
  if (!focused || !row)
    return { problems: ["no focused automation row action"], readable: 0, name: "" };

  // Alpha of any computed colour: `rgba(r, g, b, a)`, `color(srgb r g b / a)`, …
  const opaque = (color: string): boolean => {
    if (color === "transparent") return false;
    const slash = color.match(/\/\s*([\d.]+)(%?)\s*\)$/);
    if (slash) return parseFloat(slash[1]) / (slash[2] ? 100 : 1) >= 1;
    const commas = color.match(/^rgba\(([^)]+)\)$/);
    if (commas) return parseFloat(commas[1].split(",")[3] ?? "1") >= 1;
    return true;
  };
  const visible = (el: HTMLElement): boolean => {
    const cs = getComputedStyle(el);
    const b = el.getBoundingClientRect();
    return (
      cs.display !== "none" &&
      cs.visibility !== "hidden" &&
      parseFloat(cs.opacity) > 0 &&
      b.width > 0 &&
      b.height > 0
    );
  };

  // The overlay: whatever of Edit and "…" lies over the name, shown.
  const overlays = Array.from(
    row.querySelectorAll<HTMLElement>(".sidebar-list-item__more, .automation-item__edit")
  ).filter((el) => getComputedStyle(el).position === "absolute" && visible(el));
  if (overlays.length === 0) problems.push("no overlaid action shown on the focused row");

  for (const el of overlays) {
    const bg = getComputedStyle(el).backgroundColor;
    if (!opaque(bg)) problems.push(`overlay ${el.className} background ${bg} is not opaque`);
    // Nothing of the name paints over it: every sampled point hits the overlay.
    const b = el.getBoundingClientRect();
    for (const fx of [0.1, 0.5, 0.9]) {
      for (const fy of [0.3, 0.7]) {
        const x = b.left + b.width * fx;
        const y = b.top + b.height * fy;
        const hit = document.elementFromPoint(x, y);
        if (!hit || !el.contains(hit)) {
          const what = hit
            ? `${hit.tagName.toLowerCase()}.${(hit as HTMLElement).className}`
            : "nothing";
          problems.push(
            `overlay ${el.className} is under ${what} at ${Math.round(x)},${Math.round(y)}`
          );
        }
      }
    }
  }

  // The ring: drawn, and not clipped by any ancestor up to the sidebar.
  const fcs = getComputedStyle(focused);
  const ringWidth = fcs.outlineStyle === "none" ? 0 : parseFloat(fcs.outlineWidth) || 0;
  if (ringWidth <= 0 && fcs.boxShadow === "none") problems.push("focused action draws no ring");
  const reach = Math.max(0, ringWidth + (parseFloat(fcs.outlineOffset) || 0));
  const fb = focused.getBoundingClientRect();
  const ring = {
    left: fb.left - reach,
    right: fb.right + reach,
    top: fb.top - reach,
    bottom: fb.bottom + reach,
  };
  const sidebar = document.querySelector("[data-testid=sidebar]");
  for (let a = focused.parentElement; a && a !== document.body; a = a.parentElement) {
    const acs = getComputedStyle(a);
    if (acs.overflowX !== "visible" || acs.overflowY !== "visible" || acs.clipPath !== "none") {
      const ab = a.getBoundingClientRect();
      if (
        ring.left < ab.left - 0.5 ||
        ring.right > ab.right + 0.5 ||
        ring.top < ab.top - 0.5 ||
        ring.bottom > ab.bottom + 0.5
      ) {
        problems.push(`focus ring clipped by ${a.tagName.toLowerCase()}.${a.className}`);
      }
    }
    if (a === sidebar) break;
  }

  // The name's start: characters shown before the overlay (and its ring).
  const name = row.querySelector<HTMLElement>(".ui-truncate");
  let readable = 0;
  if (!name) {
    problems.push("no name on the focused row");
  } else {
    const head = name.querySelector<HTMLElement>(".ui-truncate__head") ?? name;
    const hb = head.getBoundingClientRect();
    let limit = hb.left + head.clientWidth;
    for (const el of overlays) limit = Math.min(limit, el.getBoundingClientRect().left);
    if (focused.contains(document.activeElement)) limit = Math.min(limit, ring.left);
    const walker = document.createTreeWalker(head, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      for (let i = 0; i < text.length; i++) {
        if (!text[i].trim()) continue;
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const cb = range.getBoundingClientRect();
        if (cb.width > 0 && cb.right <= limit + 0.5) readable++;
      }
    }
  }
  return { problems, readable, name: name?.textContent ?? "" };
}

/** What a focused connection row leaves of its name before its actions (#8026). */
interface NameRoom {
  /** Characters of the name's start drawn before the first shown action. */
  readable: number;
  /** Whether a middle cut's kept tail ends before the first shown action. */
  tailClear: boolean;
  /** The row's name, as rendered. */
  name: string;
}

/**
 * Runs in the browser: for the focused connection row, count the characters
 * of its name's start drawn before the first action shown beside it, and
 * check its cut name's kept tail ends before that action.
 */
function connectionNameRoom(): NameRoom {
  const row = document.activeElement?.closest<HTMLElement>(".connection-tree__item-row");
  const name = row?.querySelector<HTMLElement>(".connection-tree__label");
  if (!row || !name) return { readable: 0, tailClear: false, name: "" };
  let limit = name.getBoundingClientRect().right;
  for (const el of Array.from(row.querySelectorAll<HTMLElement>(":scope > .ui-row-actions"))) {
    const cs = getComputedStyle(el);
    const b = el.getBoundingClientRect();
    if (cs.display === "none" || parseFloat(cs.opacity) === 0 || b.width === 0) continue;
    limit = Math.min(limit, b.left);
  }
  const head = name.querySelector<HTMLElement>(".ui-truncate__head") ?? name;
  const headRight = head.getBoundingClientRect().left + head.clientWidth;
  let readable = 0;
  const walker = document.createTreeWalker(head, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? "";
    for (let i = 0; i < text.length; i++) {
      if (!text[i].trim()) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const cb = range.getBoundingClientRect();
      if (cb.width > 0 && cb.right <= Math.min(limit, headRight) + 0.5) readable++;
    }
  }
  const tail = name.querySelector<HTMLElement>(".ui-truncate__tail");
  const tailClear = !tail || tail.getBoundingClientRect().right <= limit + 0.5;
  return { readable, tailClear, name: name.textContent ?? "" };
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await page.waitForTimeout(100);
}

async function boot(page: Page, theme: string, view: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(
    ([t, v]) => {
      const state = window.__visual.store.getState() as unknown as {
        sidebarView: string;
        sidebarCollapsed: boolean;
        setSidebarView(view: string): void;
      };
      if (state.sidebarView !== v || state.sidebarCollapsed) state.setSidebarView(v);
      window.__visual.applyTheme(t);
    },
    [theme, view] as const
  );
  await page.locator("[data-testid=sidebar]").waitFor();
  await sizeSidebarToMin(page);
  await settle(page);
}

/** Mark the first action of every row matching `rows`; how many were marked. */
function markActions([rows, action]: readonly [string, string]): number {
  let n = 0;
  for (const row of Array.from(document.querySelectorAll<HTMLElement>(rows))) {
    const button = action === "self" ? row : row.querySelector<HTMLElement>(action);
    if (!button) continue;
    button.dataset.rowActionFocus = String(n++);
  }
  return n;
}

for (const theme of THEMES) {
  for (const { view, rows, action } of SIDEBARS) {
    test(`${view}: a focused row action's ring leaves the name clear (${theme})`, async ({
      page,
    }) => {
      await boot(page, theme, view);
      await page.locator(rows).first().waitFor();
      const count = await page.evaluate(markActions, [rows, action] as const);
      expect(count, `${view} has rows with actions`).toBeGreaterThan(0);
      for (let i = 0; i < count; i++) {
        const button = page.locator(`[data-row-action-focus="${i}"]`);
        // Keyboard focus, so :focus-visible draws the ring.
        await button.evaluate((el) => (el as HTMLElement).focus());
        await page.keyboard.press("Shift");
        await settle(page);
        await page
          .locator("[data-testid=sidebar]")
          .screenshot({ path: join(DIR, `${view}--${theme}--row-${i}.png`) });
        const issues = (
          await page.evaluate(auditLayout, {
            root: "[data-testid=sidebar]",
            styledClasses: STYLED_CLASSES,
          })
        ).filter((issue) => view !== "automations" || !AUTOMATION_OVERLAY(issue));
        expect.soft(issues, `${view} row ${i} focused`).toEqual([]);
        if (view === "automations") {
          const overlay = await page.evaluate(checkAutomationOverlay);
          expect.soft(overlay.problems, `${view} row ${i} overlay`).toEqual([]);
          expect
            .soft(overlay.readable, `${view} row ${i} name start readable`)
            .toBeGreaterThanOrEqual(4);
        }
        if (view === "connections") {
          const room = await page.evaluate(connectionNameRoom);
          expect
            .soft(room.readable, `${view} row ${i} name start readable (${room.name})`)
            .toBeGreaterThanOrEqual(4);
          expect.soft(room.tailClear, `${view} row ${i} name tail clear (${room.name})`).toBe(true);
        }
      }
    });
  }
}
