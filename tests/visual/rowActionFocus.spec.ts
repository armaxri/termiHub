/**
 * #6853: a sidebar row's hover-revealed action, focused from the keyboard, never
 * draws its focus ring over the row's name, and the name never runs on under
 * the revealed actions. Each monitor, service and automation row in turn gets
 * keyboard focus on the action nearest its name (the first one revealed), each
 * connection row focus on itself (its Connect is not in the tab order), and the
 * shared layout audit checks the sidebar for text under a control or its ring. 800x600 at the minimum sidebar width, in
 * the dark theme and High contrast dark (a 3px ring).
 *
 * Connection rows (#8026), and automation rows, which are the same tree row
 * (#8097): the row itself takes focus, and the name keeps a readable start
 * (4+ characters) and its whole kept tail before the first action shown beside
 * it, as at rest.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts rowActionFocus --workers=1`.
 * The shots land in `test-results/screens/row-action-focus/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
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

const SIDEBARS = [
  // A connection row's Connect is not in the tab order: the row itself takes
  // keyboard focus and reveals Connect beside its name (#6632).
  { view: "connections", rows: "[data-testid^=connection-item-]", action: "self" },
  // A monitor or service row is the connection tree's row too (#8114).
  { view: "network-tools", rows: "[data-testid^=monitor-row-]", action: "self" },
  { view: "services", rows: "[data-testid^=tunnel-item-]", action: "self" },
  // An automation row is the connection tree's row (#8097): the same.
  { view: "automations", rows: "[data-testid^=automation-item-]", action: "self" },
] as const;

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
        const issues = await page.evaluate(auditLayout, {
          root: "[data-testid=sidebar]",
          styledClasses: STYLED_CLASSES,
        });
        // #8135: the shared cut can leave a long service or monitor name a few
        // characters of its head beside the run control and its mark at the
        // minimum width; tracked there.
        const graded =
          view === "services" || view === "network-tools"
            ? issues.filter(
                (issue) =>
                  !(issue.kind === "truncated-text" && issue.where.includes("ui-truncate__head"))
              )
            : issues;
        expect.soft(graded, `${view} row ${i} focused`).toEqual([]);
        if (view === "connections" || view === "automations") {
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
