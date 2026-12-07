/**
 * Moving a tab into an existing panel and merging a split (#6750), in the
 * rendered app: the tab menu's "Move to panel ▸" submenu fits the window and
 * names the other panel by place with its active tab, and closing a split with
 * live sessions leads with "Merge into …", keeping the destructive close as
 * the second choice.
 *
 * Screenshots land in the usual screens/ folder for human review.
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

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot with a left panel ("api") and a right panel ("build", "logs"). Returns the left tab id. */
async function bootSplit(page: Page): Promise<string> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
  const leftTab = await page.evaluate(() => {
    const store = window.__visual.store;
    const local = { type: "local", config: {} };
    const id = store.getState().addTab("api", "local", local, { contentType: "terminal" });
    store.getState().splitPanel("horizontal");
    const state = store.getState() as unknown as { activePanelId: string };
    const right = state.activePanelId;
    store.getState().addTab("build", "local", local, { contentType: "terminal", panelId: right });
    store.getState().addTab("logs", "local", local, { contentType: "terminal", panelId: right });
    return id as string;
  });
  await page.locator(`[data-testid="tab-${leftTab}"]`).waitFor();
  await settle(page);
  return leftTab;
}

test.describe("Move to panel ▸ (#6750)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("lists the other panel by place and active tab, inside the window", async ({ page }) => {
    const leftTab = await bootSplit(page);
    await page.locator(`[data-testid="tab-${leftTab}"]`).click({ button: "right" });
    const trigger = page.locator("[data-testid=tab-context-move-panel]");
    await trigger.hover();
    const submenu = page.locator("[data-testid=tab-context-move-panel-submenu]");
    await submenu.waitFor();
    await settle(page);

    const items = submenu.locator('[role="menuitem"]');
    await expect(items).toHaveCount(1);
    await expect(items.first()).toContainText("Right");
    await expect(items.first()).toContainText("logs");

    const box = (await submenu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1280);
    expect(box.y + box.height).toBeLessThanOrEqual(800);

    await page.screenshot({ path: join(SCREENS, "move-tab-to-panel", "submenu--1280x800.png") });
  });
});

test.describe("merge a split instead of ending its sessions (#6750)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("leads with Merge into, then the destructive close", async ({ page }) => {
    await bootSplit(page);
    await page.locator("[data-testid=terminal-view-close-panel]").click();
    const dialog = page.locator("[data-testid=confirm-session-close-dialog]");
    await dialog.waitFor();
    await settle(page);

    await expect(dialog).toContainText("Merging moves them into the left panel instead");
    const merge = page.locator("[data-testid=confirm-dialog-confirm]");
    const close = page.locator("[data-testid=confirm-dialog-alternate]");
    await expect(merge).toHaveText(/Merge into left panel/);
    await expect(close).toHaveText(/Close panel and end 2 sessions/);
    // Neither label is cut.
    for (const button of [merge, close]) {
      const clipped = await button.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(clipped).toBe(false);
    }

    await page.screenshot({
      path: join(SCREENS, "move-tab-to-panel", "merge-dialog--1280x800.png"),
    });

    await merge.click();
    await expect(dialog).toBeHidden();
    await expect(page.locator("[data-testid=tab-bar]")).toHaveCount(1);
  });
});
