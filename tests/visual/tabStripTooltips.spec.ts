/**
 * #9751: one tooltip per hover on the tab strip. A tab's own help (its full
 * title and state) opens in the shared tooltip from the tab body; the ×, the
 * ∞ and the "Spawned" badge open only their own. Nothing on the strip carries a
 * native `title`, which WebView2 and WebKitGTK drew as a second, differently
 * styled box over the shared one. Captures each hover, with no failure toast
 * in the shot (#10048).
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { expectNoFailureToast } from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    /** What the harness exposes (see harness/boot.ts). */
    __visual: VisualHandle;
  }
}

test.use({ viewport: { width: 1280, height: 800 } });

const SHOTS = join(SCREENS, "tab-strip-tooltips");

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, scenario: VisualScenario): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

/** A plain tab, a spawned one and an agent background session. */
async function addTabs(page: Page): Promise<{ plain: string; spawned: string; bg: string }> {
  const ids = await page.evaluate(() => {
    const s = window.__visual.store.getState();
    const plain = s.addTab("build-box", "local", { type: "local", config: {} }) as string;
    const spawned = s.addTab(
      "Container: alpine:3",
      "local",
      { type: "local", config: {} },
      { spawned: true }
    ) as string;
    const bg = s.addTab(
      "agent shell",
      "remote-session",
      { type: "remote-session", config: { agentId: "a1", sessionType: "shell" } },
      { persistentConnectionId: "a1:def-1" }
    ) as string;
    return { plain, spawned, bg };
  });
  await settle(page);
  return ids;
}

/** Rest the pointer on `selector` and return every tooltip that shows. */
async function hoverTooltips(page: Page, selector: string): Promise<string[]> {
  // Off to the terminal area, where nothing has a tooltip, and let any close.
  // In steps, as a hand moves: Radix closes a tooltip on the move after the leave.
  await page.mouse.move(640, 600, { steps: 4 });
  await page.mouse.move(650, 610);
  await expect(page.locator("[role=tooltip]")).toHaveCount(0);
  await page.locator(selector).hover();
  await page.locator("[role=tooltip]").first().waitFor({ state: "attached" });
  // Past any second tooltip's open delay.
  await page.waitForTimeout(900);
  return page.locator("[role=tooltip]").allTextContents();
}

test("one themed tooltip per hover, no native title on the strip", async ({ page }) => {
  await boot(page, { terminal: true });
  const ids = await addTabs(page);
  const bar = page.locator("[data-testid=tab-bar]");

  expect(await bar.locator("[title]").count(), "native titles on the strip").toBe(0);

  const body = await hoverTooltips(page, `[data-testid="tab-${ids.plain}"] .tab__title`);
  expect(body).toHaveLength(1);
  expect(body[0]).toContain("build-box");
  await expectNoFailureToast(page);
  await page.screenshot({ path: join(SHOTS, "tab-body--1280x800.png") });

  expect(await hoverTooltips(page, `[data-testid="tab-close-${ids.plain}"]`)).toEqual(["Close"]);
  await expectNoFailureToast(page);
  await page.screenshot({ path: join(SHOTS, "tab-close--1280x800.png") });

  const spawned = await hoverTooltips(page, `[data-testid="tab-spawned-badge-${ids.spawned}"]`);
  expect(spawned).toEqual(["Spawned container"]);
  await expect(page.locator(`[data-testid="tab-spawned-badge-${ids.spawned}"]`)).toHaveClass(
    /ui-badge/
  );
  await expectNoFailureToast(page);
  await page.screenshot({ path: join(SHOTS, "tab-spawned--1280x800.png") });

  const bg = await hoverTooltips(page, `[data-testid="tab-persistent-badge-${ids.bg}"]`);
  expect(bg).toHaveLength(1);
  expect(bg[0]).toContain("Background session");
  await expectNoFailureToast(page);
  await page.screenshot({ path: join(SHOTS, "tab-background--1280x800.png") });
});
