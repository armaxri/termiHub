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

/** Boot a split: "api" on the left, "build" on the right, the left panel active. */
async function bootSplit(page: Page): Promise<{ left: string; right: string }> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    const store = window.__visual.store;
    const local = { type: "local", config: {} };
    store.getState().addTab("api", "local", local, { contentType: "terminal" });
    store.getState().splitPanel("horizontal");
    // The new right panel is the active one: the tab lands there.
    store.getState().addTab("build", "local", local, { contentType: "terminal" });
  });
  const panes = page.locator("[data-testid^=panel-content-]");
  await expect(panes).toHaveCount(2);
  const [left, right] = (await panes.evaluateAll((els) =>
    els.map((el) => el.getAttribute("data-testid")!.replace("panel-content-", ""))
  )) as [string, string];
  await page.evaluate((id) => window.__visual.store.getState().setActivePanel(id), left);
  const ids = { left, right };
  await expect(page.locator(`[data-testid="panel-content-${ids.left}"]`)).toHaveAttribute(
    "aria-current",
    "true"
  );
  return ids;
}

test.describe("the active pane follows the user (#10044)", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("a right-click in the other pane makes it the active one", async ({ page }) => {
    const { left, right } = await bootSplit(page);
    const rightPane = page.locator(`[data-testid="panel-content-${right}"]`);
    // Whatever the right-click then does (menu or paste), the press activates the pane.
    await rightPane
      .locator("[data-testid^=terminal-context-trigger-]")
      .click({ button: "right", position: { x: 100, y: 100 } });

    await expect(rightPane).toHaveAttribute("aria-current", "true");
    await expect(page.locator(`[data-testid="panel-content-${left}"]`)).not.toHaveAttribute(
      "aria-current",
      "true"
    );
  });

  test("Tab moving focus into the other pane makes it the active one", async ({ page }) => {
    const { left, right } = await bootSplit(page);
    const leftPane = page.locator(`[data-testid="panel-content-${left}"]`);
    const rightPane = page.locator(`[data-testid="panel-content-${right}"]`);
    await leftPane.locator("[role=tab][aria-selected=true]").focus();
    await expect(leftPane).toHaveAttribute("aria-current", "true");

    // From the divider, the next Tab stop is the right pane's tab strip.
    await page.locator('.split-view__resize-handle[aria-orientation="vertical"]').focus();
    await page.keyboard.press("Tab");
    expect(await rightPane.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await expect(rightPane).toHaveAttribute("aria-current", "true");
    await expect(leftPane).not.toHaveAttribute("aria-current", "true");
  });
});
