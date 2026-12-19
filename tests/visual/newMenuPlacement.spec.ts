/**
 * #8120: the Saved sidebar's "New ▾" menu opens beside its trigger, into the
 * sidebar, never leftwards over the activity bar. Checked at the minimum and a
 * wide sidebar width, with the activity bar on the left (the default) and on
 * the right.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts
 * newMenuPlacement --workers=1`. The shots land in
 * `test-results/screens/new-menu-placement/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { setSidebarWidth, sidebarMinWidth } from "./sidebarSize";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "new-menu-placement");

test.use({ viewport: { width: 1280, height: 768 } });

/** Two frames and a short pause: the menu has been placed. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await page.waitForTimeout(150);
}

/** Boot on the Connections sidebar, the activity bar on `side`. */
async function boot(page: Page, side: "left" | "right"): Promise<void> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((position) => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
      updateLayoutConfig(patch: { activityBarPosition: string }): void;
    };
    state.updateLayoutConfig({ activityBarPosition: position });
    if (state.sidebarView !== "connections" || state.sidebarCollapsed)
      state.setSidebarView("connections");
  }, side);
  await settle(page);
}

for (const side of ["left", "right"] as const) {
  for (const width of ["minimum", "wide"] as const) {
    test(`New menu opens into the sidebar (activity bar ${side}, ${width} sidebar)`, async ({
      page,
    }) => {
      await boot(page, side);
      await setSidebarWidth(page, width === "minimum" ? await sidebarMinWidth(page) : 420);
      await settle(page);

      await page.getByTestId("connection-list-new-menu").click();
      const menu = page.getByTestId("connection-list-new-menu-content");
      await menu.waitFor();
      await settle(page);

      const boxes = await page.evaluate(() => {
        const rect = (sel: string) => {
          const b = document.querySelector(sel)!.getBoundingClientRect();
          return { left: b.left, right: b.right };
        };
        return {
          bar: rect("nav.activity-bar"),
          sidebar: rect("[data-testid=sidebar]"),
          trigger: rect("[data-testid=connection-list-new-menu]"),
          menu: rect("[data-testid=connection-list-new-menu-content]"),
        };
      });
      await page.screenshot({ path: join(DIR, `${side}-${width}.png`) });

      // Never over the activity bar.
      const overlap =
        Math.min(boxes.menu.right, boxes.bar.right) - Math.max(boxes.menu.left, boxes.bar.left);
      expect(overlap, JSON.stringify(boxes)).toBeLessThanOrEqual(0);
      // Beside its trigger: the menu's start lines up with the trigger's start.
      expect(
        Math.abs(boxes.menu.left - boxes.trigger.left),
        JSON.stringify(boxes)
      ).toBeLessThanOrEqual(1);
    });
  }
}
