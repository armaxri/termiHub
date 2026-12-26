/**
 * Closing a tab group with live sessions (#8363), in the rendered app: like a
 * split's close, the dialog leads with "Move tabs to “…”" its neighbouring
 * group, which keeps every session, and its destructive button names what it
 * ends. "Close other groups" (#8382) asks once for every group it closes.
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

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

/**
 * Boot with "Main" (one shell), "Staging" (two shells, shown) and "Prod" (one
 * shell). Returns the group ids.
 */
async function bootGroups(page: Page): Promise<{ main: string; staging: string; prod: string }> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
  const ids = await page.evaluate(() => {
    const store = window.__visual.store;
    const local = { type: "local", config: {} };
    const add = (title: string) =>
      store.getState().addTab(title, "local", local, { contentType: "terminal" });
    add("api");
    const staging = store.getState().addTabGroup("Staging") as string;
    add("build");
    add("logs");
    const prod = store.getState().addTabGroup("Prod") as string;
    add("deploy");
    store.getState().setActiveTabGroup(staging);
    return { staging, prod };
  });
  // The first group was there before: read its id off its chip and name it.
  const first = page.locator(".tab-group-chip[data-tab-group-id]").first();
  await first.waitFor();
  const main = (await first.getAttribute("data-tab-group-id"))!;
  await page.evaluate((id) => window.__visual.store.getState().renameTabGroup(id, "Main"), main);
  await page.locator(`[data-testid="tab-group-chip-${ids.staging}"]`).waitFor();
  await settle(page);
  return { main, ...ids };
}

/** Every button keeps its label on one line, and all share one row. */
async function expectOneRow(page: Page, width: number): Promise<void> {
  const cancel = page.locator("[data-testid=confirm-dialog-cancel]");
  const buttons: Locator[] = [
    cancel,
    page.locator("[data-testid=confirm-dialog-alternate]"),
    page.locator("[data-testid=confirm-dialog-confirm]"),
  ];
  const lineHeight = (await cancel.boundingBox())!.height;
  for (const button of buttons) {
    const clipped = await button.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(clipped).toBe(false);
    expect(Math.abs((await button.boundingBox())!.height - lineHeight)).toBeLessThanOrEqual(1);
  }
  const tops = await Promise.all(buttons.map(async (b) => (await b.boundingBox())!.y));
  for (const top of tops) expect(Math.abs(top - tops[0])).toBeLessThanOrEqual(1);
  const box = (await page.locator(".ui-modal").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
}

for (const [width, height] of [
  [1280, 800],
  [800, 600],
] as const) {
  test.describe(`close a tab group, keeping its sessions (#8363) at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("leads with Move tabs to the neighbour, then the named close", async ({ page }) => {
      const { staging } = await bootGroups(page);
      await page
        .locator(`[data-testid="tab-group-chip-${staging}"] [data-testid=tab-group-chip-close]`)
        .click();
      const dialog = page.locator("[data-testid=confirm-session-close-dialog]");
      await dialog.waitFor();
      await settle(page);

      await expect(dialog).toContainText(
        "Move the tabs into “Main” to keep everything, or close and lose what's marked below."
      );
      await expect(page.locator("[data-testid=confirm-dialog-confirm]")).toHaveText(
        /Move tabs to “Main”/
      );
      await expect(page.locator("[data-testid=confirm-dialog-alternate]")).toHaveText(
        /Close and end 2 sessions/
      );
      await expectOneRow(page, width);

      await page.screenshot({
        path: join(SCREENS, "close-group", `move-dialog--${width}x${height}.png`),
      });
    });

    test("Close other groups asks once for every other group", async ({ page }) => {
      const { staging } = await bootGroups(page);
      await page.locator(`[data-testid="tab-group-chip-${staging}"]`).click({ button: "right" });
      await page.locator("[data-testid=tab-group-ctx-close-others]").click();
      const dialog = page.locator("[data-testid=confirm-session-close-dialog]");
      await dialog.waitFor();
      await settle(page);

      await expect(dialog).toContainText("Close 2 other groups?");
      await expect(dialog).toContainText("If you close groups “Main” and “Prod”:");
      await expect(page.locator("[data-testid=confirm-dialog-confirm]")).toHaveText(
        /Move tabs to “Staging”/
      );
      await expect(page.locator("[data-testid=confirm-dialog-alternate]")).toHaveText(
        /Close and end 2 sessions/
      );
      await expectOneRow(page, width);

      await page.screenshot({
        path: join(SCREENS, "close-group", `close-others-dialog--${width}x${height}.png`),
      });
    });
  });
}
