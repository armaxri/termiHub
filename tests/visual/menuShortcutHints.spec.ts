/**
 * Menu shortcut hints (#7173), in the rendered app: the tab menu shows the keys
 * for Pin, Move left / right and Close tab, and the connection and folder
 * menus show Enter, F2 and Delete — in the same shortcut slot as the terminal
 * menu. Screenshots of both menus land in screens/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { menuLabelLeft } from "./harness/menuLabel";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const CONNECTION = "hints-web01";
const SCENARIO: VisualScenario = {
  populated: true,
  extraConnections: [
    {
      id: CONNECTION,
      name: "web01",
      folderId: null,
      config: { type: "local", config: { shell: "bash" } },
    },
  ],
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

const shortcut = (page: Page, testId: string) =>
  page.locator(`[data-testid="${testId}"] .ui-menu__shortcut`);

async function boot(page: Page): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.evaluate(() => window.__visual.applyTheme("dark"));
  await page.locator(`[data-testid="connection-item-${CONNECTION}"]`).waitFor();
  await settle(page);
}

async function shoot(page: Page, name: string): Promise<void> {
  const menu = page.locator("[role=menu]").first();
  await menu.waitFor();
  await settle(page);
  await menu.screenshot({ path: join(SCREENS, "menu-shortcut-hints", `${name}.png`) });
}

test("the tab menu shows the keys for its actions", async ({ page }) => {
  await boot(page);
  const ids = await page.evaluate(() => {
    const store = window.__visual.store;
    const local = { type: "local", config: {} };
    return ["api", "build", "logs"].map(
      (title) =>
        store.getState().addTab(title, "local", local, { contentType: "terminal" }) as string
    );
  });
  await page.locator(`[data-testid="tab-${ids[1]}"]`).click({ button: "right" });
  await page.locator("[data-testid=tab-context-pin]").waitFor();

  await expect(shortcut(page, "tab-context-pin")).toHaveText(/P$/);
  await expect(shortcut(page, "tab-context-move-left")).toHaveText(/Shift\+←$/);
  await expect(shortcut(page, "tab-context-move-right")).toHaveText(/Shift\+→$/);
  await expect(shortcut(page, "tab-context-close")).toHaveText(/W$/);
  // Items without a key invent none.
  await expect(shortcut(page, "tab-context-close-others")).toHaveCount(0);
  // The Horizontal scrolling check box stands in the icon column, so its label
  // lines up with Pin's and Close tab's (#8367).
  const pin = await menuLabelLeft(page, "tab-context-pin");
  expect(await menuLabelLeft(page, "tab-context-horizontal-scroll")).toBeCloseTo(pin, 0);
  expect(await menuLabelLeft(page, "tab-context-close")).toBeCloseTo(pin, 0);
  await shoot(page, "tab-menu");
});

test("the connection and folder menus show Enter, F2 and Delete", async ({ page }) => {
  await boot(page);
  await page.locator(`[data-testid="connection-item-${CONNECTION}"]`).click({ button: "right" });
  await page.locator("[data-testid=context-connection-connect]").waitFor();

  await expect(shortcut(page, "context-connection-connect")).toHaveText("Enter");
  // Connect in new panel follows Connect, as in Recent (#8201), with no key of its own.
  await expect(page.locator("[data-testid=context-connection-connect-new-panel]")).toBeVisible();
  await expect(shortcut(page, "context-connection-connect-new-panel")).toHaveCount(0);
  // Edit… opens the editor; Rename carries F2 (#7966).
  await expect(shortcut(page, "context-connection-edit")).toHaveCount(0);
  await expect(shortcut(page, "context-connection-rename")).toHaveText("F2");
  await expect(shortcut(page, "context-connection-delete")).toHaveText("Delete");
  await shoot(page, "connection-menu");

  await page.keyboard.press("Escape");
  await page.locator("[role=menu]").waitFor({ state: "detached" });
  await page.locator("[data-testid^=folder-toggle-]").first().click({ button: "right" });
  await page.locator("[data-testid=context-folder-rename]").waitFor();

  await expect(shortcut(page, "context-folder-rename")).toHaveText("F2");
  await expect(shortcut(page, "context-folder-delete")).toHaveText("Delete");
  await shoot(page, "folder-menu");
});
