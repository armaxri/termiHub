/**
 * #6848: the shared filter on remote agents works like the saved tree's
 * (#6840). Captured at the minimum sidebar width:
 *
 * - `folder-match.png`: "racks" matches the lab agent's "Bench racks" folder,
 *   which shows with its subfolder and connections, and the description of
 *   "Bench power"; the count says 2 matches.
 * - `agent-name-match.png`: "firewall" is painted inside the lab agent's
 *   two-line name, and the agent shows its whole tree.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts
 * agentFilter --workers=1`. The shots land in
 * `test-results/screens/agent-filter/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "agent-filter");

test.use({ viewport: { width: 800, height: 700 } });

/** Two frames and a short pause: ResizeObservers and the cut heads have run. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await page.waitForTimeout(200);
}

const SCENARIO: VisualScenario = { agentFilterTree: true };

/** Boot the app on the Connections sidebar at its minimum width. */
async function boot(page: Page): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== "connections" || state.sidebarCollapsed)
      state.setSidebarView("connections");
  });
  const width = Number(
    await page.locator("[role=separator][aria-valuemin]").first().getAttribute("aria-valuemin")
  );
  await page.evaluate(
    (w) =>
      (
        window.__visual.store.getState() as unknown as { setSidebarWidth(w: number): void }
      ).setSidebarWidth(w),
    width
  );
  await settle(page);
}

async function filter(page: Page, query: string): Promise<void> {
  await page.getByTestId("connection-filter-input").fill(query);
  await settle(page);
}

/** The text of every range in the filter's match highlight. */
function highlightedText(): string[] {
  const registry = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> }).highlights;
  const highlight = registry?.get("tree-filter-match");
  return highlight ? Array.from(highlight, (r) => r.toString()) : [];
}

test("an agent folder name match shows the folder with all its contents", async ({ page }) => {
  await boot(page);
  await filter(page, "racks");

  await expect(page.getByTestId("agent-folder-toggle-agent-f-racks")).toBeVisible();
  await expect(page.getByTestId("agent-folder-toggle-agent-f-left")).toBeVisible();
  await expect(page.getByTestId("agent-definition-agent-def-uart")).toBeVisible();
  await expect(page.getByTestId("agent-definition-agent-def-probe")).toBeVisible();
  await expect(page.getByTestId("agent-folder-toggle-agent-f-misc")).toHaveCount(0);
  await expect(page.getByTestId("agent-definition-agent-def-home")).toHaveCount(0);
  // The folder and the connection whose description matches; the folder's
  // contents show but are not counted.
  await expect(page.getByTestId("connection-filter-count")).toHaveText("2 matches");
  await expect(page.getByTestId("connections-filter-empty")).toHaveCount(0);
  expect(await page.evaluate(highlightedText)).toEqual(["racks"]);
  await expect(
    page.getByTestId("agent-definition-description-agent-def-desc").locator("mark")
  ).toHaveText("racks");
  await page.getByTestId("sidebar").screenshot({ path: join(DIR, "folder-match.png") });
});

test("an agent name match is painted and the agent shows its whole tree", async ({ page }) => {
  await boot(page);
  await filter(page, "firewall");

  await expect(page.getByTestId("connection-filter-count")).toHaveText("1 match");
  expect(await page.evaluate(highlightedText)).toEqual(["firewall"]);
  await expect(page.getByTestId("agent-folder-toggle-agent-f-misc")).toBeVisible();
  await page.getByTestId("sidebar").screenshot({ path: join(DIR, "agent-name-match.png") });
});
