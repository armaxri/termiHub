/**
 * The large-tree tools (#6842), in the rendered app, on a 200-connection
 * fixture tree (20 folders of 10 connections, one with a subfolder, plus an
 * empty folder):
 *
 * - collapsed, every folder shows how many connections it holds, subfolders
 *   included, and the expanded empty folder says how to fill it;
 * - the Saved header's "More tree actions" menu collapses and expands every
 *   folder, persisted through `save_folder`;
 * - "Sort by name" from the root menu puts the folders in natural order
 *   (Site 2 before Site 10) through `move_folder` + `reorder_connections`,
 *   and Undo puts them back.
 *
 * Screenshots land in screens/large-tree/ for human review, in the dark and
 * light themes. Run one spec at a time:
 * `pnpm exec playwright test -c tests/visual/playwright.config.ts largeTree --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const SITES = 20;
const PER_SITE = 10;
/** Site numbers in creation order, so the tree starts out unsorted. */
const ORDER = [7, 12, 3, 19, 1, 15, 10, 5, 20, 2, 14, 8, 17, 4, 11, 16, 6, 13, 9, 18];

const siteId = (n: number) => `lt-site-${n}`;

function largeTree(): Pick<VisualScenario, "extraFolders" | "extraConnections"> {
  const folders: unknown[] = ORDER.map((n) => ({
    id: siteId(n),
    name: `Site ${n}`,
    parentId: null,
    isExpanded: false,
  }));
  folders.push({ id: "lt-site-3/edge", name: "Edge", parentId: siteId(3), isExpanded: false });
  folders.push({ id: "lt-inbox", name: "Inbox", parentId: null, isExpanded: true });
  const connections: unknown[] = [];
  for (const n of ORDER) {
    for (let k = PER_SITE; k >= 1; k--) {
      // Half of Site 3 lives in its Edge subfolder: Site 3 still counts 10.
      const folderId = n === 3 && k > 5 ? "lt-site-3/edge" : siteId(n);
      connections.push({
        id: `lt-${n}-host${k}`,
        name: `site${n}-host${k}`,
        folderId,
        config: { type: "local", config: { shell: "bash" } },
      });
    }
  }
  expect(connections).toHaveLength(SITES * PER_SITE);
  return { extraFolders: folders, extraConnections: connections };
}

const folderRow = (page: Page, id: string) => page.locator(`[data-testid="folder-toggle-${id}"]`);

test.use({ viewport: { width: 1100, height: 900 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  const scenario: VisualScenario = { populated: true, ...largeTree() };
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await folderRow(page, siteId(7)).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

async function capture(page: Page, testInfo: TestInfo, name: string, what: string) {
  const file = join(SCREENS, "large-tree", `${name}.png`);
  await page.locator("[data-testid=sidebar]").screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(what, { path: file, contentType: "image/png" });
}

const rootSiteNames = (page: Page) =>
  page
    .locator('[data-testid^="folder-toggle-lt-site-"][aria-level="1"] .connection-tree__label')
    .allTextContents();

for (const theme of ["dark", "light"] as const) {
  test(`a 200-connection tree, collapsed, shows each folder's count (${theme})`, async ({
    page,
  }, testInfo) => {
    await boot(page, theme);
    await expect(
      page.locator('[data-testid^="folder-toggle-lt-site-"][aria-level="1"]')
    ).toHaveCount(SITES);
    await expect(page.locator(`[data-testid="folder-toggle-${siteId(7)}-count"]`)).toHaveText("10");
    // Site 3's count includes its Edge subfolder.
    await expect(page.locator(`[data-testid="folder-toggle-${siteId(3)}-count"]`)).toHaveText("10");
    await expect(folderRow(page, siteId(7))).toHaveAccessibleName(/Site 7, 10 connections/);
    await expect(page.locator('[data-testid="folder-empty-hint-lt-inbox"]')).toContainText(
      "Empty — drag connections here or"
    );
    await capture(page, testInfo, `collapsed-${theme}`, `200-row tree collapsed (${theme})`);
  });
}

test("Expand all and Collapse all persist every folder", async ({ page }, testInfo) => {
  await boot(page, "dark");
  await page.locator("[data-testid=connection-list-tree-menu]").click();
  await expect(page.locator("[data-testid=connection-list-tree-menu-content]")).toBeVisible();
  await capture(page, testInfo, "tree-menu-dark", "Saved header tree menu");
  await page.locator("[data-testid=connection-list-expand-all]").click();
  await expect(page.locator('[data-testid="connection-item-lt-7-host1"]')).toBeVisible();
  await expect(page.locator(`[data-testid="folder-toggle-${siteId(7)}-count"]`)).toHaveCount(0);
  await capture(page, testInfo, "expanded-dark", "200-row tree expanded");

  await page.locator("[data-testid=connection-list-tree-menu]").click();
  await page.locator("[data-testid=connection-list-collapse-all]").click();
  await expect(page.locator('[data-testid="connection-item-lt-7-host1"]')).toHaveCount(0);
  const invoked = await page.evaluate(() => window.__VISUAL_INVOKED__ ?? []);
  expect(invoked.filter((c) => c === "save_folder").length).toBeGreaterThan(SITES);
});

test("Sort by name orders the top level naturally, and Undo restores it", async ({
  page,
}, testInfo) => {
  await boot(page, "dark");
  const before = await rootSiteNames(page);
  expect(before.slice(0, 3)).toEqual(["Site 7", "Site 12", "Site 3"]);

  // On the tree itself, not on a row: the root menu.
  await page
    .locator('[role="tree"][aria-label="Connections"]')
    .dispatchEvent("contextmenu", { bubbles: true, clientX: 120, clientY: 200 });
  await page.locator("[data-testid=context-root-sort-by-name]").click();
  await expect(page.locator("[data-testid=sort-by-name-undo-toast]")).toContainText(
    "Sorted the top level by name"
  );
  await expect
    .poll(() => rootSiteNames(page))
    .toEqual(Array.from({ length: SITES }, (_, i) => `Site ${i + 1}`));
  const invoked = await page.evaluate(() => window.__VISUAL_INVOKED__ ?? []);
  expect(invoked).toContain("move_folder");
  await capture(page, testInfo, "sorted-dark", "top level sorted by name, with Undo");

  await page.locator("[data-testid=sort-by-name-undo-toast-undo]").click();
  await expect.poll(() => rootSiteNames(page)).toEqual(before);
});
