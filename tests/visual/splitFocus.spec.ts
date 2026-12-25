/**
 * After a keyboard split the panel with the active frame holds focus (#8592).
 *
 * Split right and Split down by their shortcuts make the new, empty panel the
 * active one. Focus moves onto its first next step instead of staying in the
 * old panel, and the split is announced through the app announcer.
 */

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

/** Boot with one terminal tab and focus its tab in the tab strip. */
async function bootOneTab(page: Page): Promise<void> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    const local = { type: "local", config: {} };
    window.__visual.store.getState().addTab("api", "local", local, { contentType: "terminal" });
  });
  const tab = page.locator("[data-testid^=panel-content-] [role=tab][aria-selected=true]").first();
  await tab.focus();
  await expect(tab).toBeFocused();
}

/** The default shortcut of `action` on the platform the page runs on. */
async function shortcut(page: Page, action: "split-right" | "split-down"): Promise<string> {
  const mac = await page.evaluate(() => navigator.userAgent.includes("Macintosh"));
  if (action === "split-right") return mac ? "Meta+Backslash" : "Shift+Alt+Backslash";
  return mac ? "Meta+Shift+Backslash" : "Shift+Alt+Minus";
}

for (const [action, words] of [
  ["split-right", "Split right"],
  ["split-down", "Split down"],
] as const) {
  test(`${words} by keyboard focuses the new empty panel and announces it (#8592)`, async ({
    page,
  }) => {
    await bootOneTab(page);
    await page.keyboard.press(await shortcut(page, action));

    const emptyPanel = page.locator("[data-testid=empty-panel-state]");
    await expect(emptyPanel).toHaveCount(1);
    const newPanel = page.locator("[data-testid^=panel-content-]", { has: emptyPanel });
    await expect
      .poll(() =>
        newPanel.evaluate((el) => el.contains(document.activeElement) && el !== document.body)
      )
      .toBe(true);
    await expect(page.locator("[data-testid=app-announcer-polite]")).toContainText(
      `${words}. The new panel is empty.`
    );
  });
}
