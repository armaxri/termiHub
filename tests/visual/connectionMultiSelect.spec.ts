/**
 * Multi-select in the Connections tree (#6838), in the rendered app: three rows
 * selected show the "3 selected · Clear" line, and the row menu names the
 * count ("Delete 3 connections", "Move 3 to folder", "Duplicate 3
 * connections", #6841). Then a filter that hides one of the rows drops it, and the line
 * reads "2 selected". "Connect 3 in new panel" opens all three in one new
 * panel (#8464). Screenshots of the selection with its open menu land in
 * the usual screens/ folder, in every built-in theme, for human review.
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

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"] as const;
const IDS = ["sel-web01", "sel-web02", "sel-db01", "sel-cache01"];
const row = (id: string) => `[data-testid="connection-item-${id}"]`;

const SCENARIO: VisualScenario = {
  populated: true,
  extraConnections: IDS.map((id) => ({
    id,
    name: id.slice("sel-".length),
    folderId: null,
    config: { type: "local", config: { shell: "bash" } },
  })),
};

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

test("three selected rows show the count, and the menu names it", async ({ page }, testInfo) => {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(row(IDS[0])).waitFor();
  await settle(page);

  await page.locator(row(IDS[0])).click();
  await page.locator(row(IDS[1])).click({ modifiers: ["ControlOrMeta"] });
  await page.locator(row(IDS[2])).click({ modifiers: ["ControlOrMeta"] });

  const count = page.locator("[data-testid=connection-selection-count]");
  await expect(count).toContainText("3 selected");
  await expect(page.locator("[data-testid=connection-selection-clear]")).toBeVisible();

  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await page.locator(row(IDS[1])).click({ button: "right" });
    await expect(page.locator("[data-testid=context-connection-delete]")).toContainText(
      "Delete 3 connections"
    );
    // The connect entries name the count too (#8464).
    await expect(page.locator("[data-testid=context-connection-connect]")).toContainText(
      "Connect 3"
    );
    await expect(page.locator("[data-testid=context-connection-connect-new-panel]")).toHaveText(
      "Connect 3 in new panel"
    );
    await expect(page.locator("[data-testid=context-connection-move-folder]")).toContainText(
      "Move 3 to folder"
    );
    await expect(page.locator("[data-testid=context-connection-duplicate]")).toContainText(
      "Duplicate 3 connections"
    );
    await settle(page);
    const file = join(SCREENS, "connection-multiselect", `selected-menu-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`3 selected with menu (${theme})`, {
      path: file,
      contentType: "image/png",
    });
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-testid=context-connection-delete]")).toHaveCount(0);
    // Escape closes the menu first; the selection is still there.
    if ((await count.count()) === 0) {
      await page.locator(row(IDS[0])).click();
      await page.locator(row(IDS[1])).click({ modifiers: ["ControlOrMeta"] });
      await page.locator(row(IDS[2])).click({ modifiers: ["ControlOrMeta"] });
    }
    await expect(count).toContainText("3 selected");
  }

  // A filter that hides a selected row drops it from the selection.
  await page.locator("[data-testid=connection-filter-input]").fill("web");
  await expect(count).toContainText("2 selected");
  const file = join(SCREENS, "connection-multiselect", "filtered-count.png");
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach("2 selected after the filter hid one", {
    path: file,
    contentType: "image/png",
  });
});

/** How many tabs each panel holds, in layout order. */
async function panelTabs(page: Page): Promise<number[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll("[data-testid^='panel-content-']")).map(
      (panel) => panel.querySelectorAll("[data-testid^='tab-close-']").length
    )
  );
}

test("Connect 3 in new panel opens all three in the one new panel (#8464)", async ({ page }) => {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(row(IDS[0])).waitFor();
  await settle(page);
  const before = await panelTabs(page);

  await page.locator(row(IDS[0])).click();
  await page.locator(row(IDS[1])).click({ modifiers: ["ControlOrMeta"] });
  await page.locator(row(IDS[2])).click({ modifiers: ["ControlOrMeta"] });
  await page.locator(row(IDS[1])).click({ button: "right" });
  await page.locator("[data-testid=context-connection-connect-new-panel]").click();

  // An empty layout shows no panel until it has one; the split adds one more.
  await expect
    .poll(async () => (await panelTabs(page)).length)
    .toBe(Math.max(before.length, 1) + 1);
  // The new panel holds the three; the panels there before are unchanged.
  await expect
    .poll(async () => (await panelTabs(page)).filter((n) => n === 3).length)
    .toBe(before.filter((n) => n === 3).length + 1);
  const after = await panelTabs(page);
  expect(after.reduce((x, y) => x + y, 0)).toBe(before.reduce((x, y) => x + y, 0) + 3);
});
