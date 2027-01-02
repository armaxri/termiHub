/**
 * Focus after a Move to folder from the row menu (#10020), in the rendered
 * app at 800x600: the keyboard route (Shift+F10 ▸ Move to folder ▸ folder)
 * into a closed folder leaves focus on that folder's row, inside the list, as
 * a drop does (#7991), never on the activity bar. Into an open folder the
 * moved row keeps it.
 */

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const SCENARIO: VisualScenario = {
  populated: true,
  automationData: {
    folders: [
      { id: "af-ops", name: "Ops", parentId: null, isExpanded: false },
      { id: "af-open", name: "Release", parentId: null, isExpanded: true },
    ],
  },
};
const id = (testId: string) => `[data-testid="${testId}"]`;

test.use({ viewport: { width: 800, height: 600 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== "automations") state.setSidebarView("automations");
  });
  await page.locator(id("folder-toggle-af-ops")).waitFor();
  await settle(page);
}

/** The test id of the focused element, or `null`. */
async function focusedTestId(page: Page): Promise<string | null> {
  return page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? null);
}

/**
 * Press ArrowDown until the element with `testId` has focus. A menu moves
 * focus a task after the key (Radix's roving focus defers it with a
 * timeout), and a queued key is handled before that task runs, so each press
 * waits for focus to leave the item it started on. Without the wait, presses
 * pile up on one item and the menu can skip past the target, or an early
 * press lands on the parent menu and closes the submenu.
 */
async function arrowTo(page: Page, testId: string): Promise<void> {
  for (let i = 0; i < 30; i++) {
    const at = await focusedTestId(page);
    if (at === testId) return;
    await page.keyboard.press("ArrowDown");
    await page
      .waitForFunction(
        (from) => (document.activeElement?.getAttribute("data-testid") ?? null) !== from,
        at,
        { timeout: 2_000 }
      )
      .catch(() => undefined);
  }
  throw new Error(`ArrowDown never reached ${testId}; focus is on ${await focusedTestId(page)}`);
}

/** Move `row` into `folderId` with the keys: Shift+F10, Move to folder ▸, the folder, Enter. */
async function moveByKeys(page: Page, rowTestId: string, folderId: string): Promise<void> {
  const automationId = rowTestId.replace("automation-item-", "");
  const submenu = `automation-menu-move-folder-${automationId}`;
  await page.locator(id(rowTestId)).focus();
  await page.keyboard.press("Shift+F10");
  await page.locator(`[role="menu"] ${id(submenu)}`).waitFor();
  await arrowTo(page, submenu);
  await page.keyboard.press("ArrowRight");
  await page.locator(id(`${submenu}-submenu`)).waitFor();
  // ArrowRight moves focus into the submenu; an ArrowDown before it gets
  // there would go to the parent menu.
  await page.waitForFunction(
    (sub) => !!document.activeElement?.closest(`[data-testid="${sub}"]`),
    `${submenu}-submenu`
  );
  await arrowTo(page, `${submenu}-${folderId}`);
  await page.keyboard.press("Enter");
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await settle(page);
}

/** Where focus is: its test id, role, and whether it is inside the automations tree. */
async function focused(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    return {
      testId: el?.getAttribute("data-testid") ?? null,
      role: el?.getAttribute("role") ?? null,
      inList: !!el?.closest('aside.sidebar [role="tree"]'),
      inActivityBar: !!el?.closest("nav.activity-bar"),
    };
  });
}

test("menu Move to folder into a closed folder keeps focus on that folder", async ({ page }) => {
  await boot(page);
  await moveByKeys(page, "automation-item-m-1", "af-ops");

  await expect(page.locator(id("automation-item-m-1"))).toHaveCount(0);
  await expect(page.locator(id("folder-toggle-af-ops"))).toBeFocused();
  // Past focus recovery's frame: it did not pull focus on to the activity bar.
  await settle(page);
  expect(await focused(page)).toEqual({
    testId: "folder-toggle-af-ops",
    role: "treeitem",
    inList: true,
    inActivityBar: false,
  });
});

test("menu Move to folder into an open folder keeps focus on the moved row", async ({ page }) => {
  await boot(page);
  await moveByKeys(page, "automation-item-m-1", "af-open");

  await expect(page.locator(id("automation-item-m-1"))).toHaveAttribute("aria-level", "2");
  await expect(page.locator(id("automation-item-m-1"))).toBeFocused();
  await settle(page);
  expect(await focused(page)).toEqual({
    testId: "automation-item-m-1",
    role: "treeitem",
    inList: true,
    inActivityBar: false,
  });
});
