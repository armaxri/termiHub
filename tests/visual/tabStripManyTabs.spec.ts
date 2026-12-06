/**
 * #6507: a strip of many tabs must settle. With 1280x800 and tabs `bash`,
 * `bash 2` … the 27th tab flipped the strip between two layouts forever —
 * `20 more` / `21 more` changed the strip's width, which changed the fill
 * width (#6410), which changed how many tabs were hidden — and React gave up
 * with "Maximum update depth exceeded" (#185), crashing the panel (nightly
 * perf_01, run 47528878439). Tabs are added one by one, as the nightly does,
 * at a few window widths.
 */

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";

declare global {
  interface Window {
    /** What the harness exposes (see harness/boot.ts). */
    __visual: VisualHandle;
  }
}

const TABS = 40;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

for (const width of [1280, 1440, 1100, 960]) {
  test(`${TABS} tabs added one by one settle at ${width}px (#6507)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/tests/visual/harness/index.html");
    await page.waitForFunction(() => window.__visual !== undefined);
    await page.locator("[data-testid=sidebar]").waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    const loops = () => errors.filter((e) => /Maximum update depth|#185/.test(e));
    for (let i = 1; i <= TABS; i++) {
      await page.evaluate(
        (title) =>
          window.__visual.store
            .getState()
            .addTab(title, "local", { type: "local", config: {} }, { contentType: "terminal" }),
        i === 1 ? "bash" : `bash ${i}`
      );
      await settle(page);
      expect(loops(), `after tab ${i}`).toEqual([]);
    }
    await page.waitForTimeout(300);
    expect(loops()).toEqual([]);
    // The panel did not crash: every tab is still in the strip.
    await expect(page.locator('[data-testid=tab-bar] [role="tab"]')).toHaveCount(TABS);
  });
}
