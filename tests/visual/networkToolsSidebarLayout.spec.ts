/**
 * #8145: Network tools follows the shared header order. The view opens with
 * the shared toolbar (`SidebarToolbar`) holding "New monitor" first, the
 * Monitors list has no inline "New monitor" row, and every row of the view
 * (quick actions, monitors, "View open ports") starts its icon at one left
 * edge, the shared tree row indent.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts networkToolsSidebarLayout --workers=1`.
 * The shots land in `test-results/screens/network-tools-layout/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "network-tools-layout");

/** Two frames and a short pause: ResizeObservers have run. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await page.waitForTimeout(200);
}

async function bootNetworkTools(page: Page, theme: "dark" | "light"): Promise<void> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== "network-tools" || state.sidebarCollapsed) {
      state.setSidebarView("network-tools");
    }
  });
  await page.locator("[data-testid=monitor-url-mon-api]").waitFor();
  await settle(page);
}

for (const [width, height] of [
  [800, 600],
  [1280, 800],
] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`network tools: toolbar first, one row indent (${width}, ${theme})`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await bootNetworkTools(page, theme);
      const sidebar = page.locator("[data-testid=network-tools-sidebar]");
      await page
        .locator("[data-testid=sidebar]")
        .screenshot({ path: join(DIR, `network-tools-${width}-${theme}.png`) });

      // The shared toolbar opens the view, "New monitor" first in it.
      const toolbar = sidebar.locator(":scope > .sidebar-toolbar").first();
      await expect(toolbar, "the view opens with the shared toolbar").toBeVisible();
      const first = toolbar.locator("button").first();
      await expect(first).toHaveAttribute("data-testid", "network-new-monitor");
      // No inline "New monitor" row in the list: only the toolbar's.
      await expect(page.locator("[data-testid=network-new-monitor]")).toHaveCount(1);
      await expect(
        page.locator("[data-testid=network-monitors-section] [data-testid=network-new-monitor]")
      ).toHaveCount(0);

      // One left edge for every row's icon.
      const edges = await page.evaluate(() => {
        const rows = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-testid^="network-quick-action-"], [data-testid^="monitor-row-"]'
          )
        );
        return rows.map((row) => ({
          id: row.dataset.testid ?? "",
          x: Math.round(row.querySelector("svg")!.getBoundingClientRect().left),
        }));
      });
      expect(edges.length, "quick actions and monitors render").toBeGreaterThan(7);
      const xs = new Set(edges.map((e) => e.x));
      expect([...xs], `every row's icon starts at one x: ${JSON.stringify(edges)}`).toHaveLength(1);
    });
  }
}
