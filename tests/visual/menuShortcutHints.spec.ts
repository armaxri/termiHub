/**
 * Menu shortcut hints (#7173), in the rendered app: the tab menu shows the keys
 * for Pin, Move left / right and Close tab, and the connection and folder
 * menus show Enter, F2 and Delete — in the same shortcut slot as the terminal
 * menu. The tab-group chip menu shows the tab menu's icons and keys (#8362). Screenshots of both menus land in screens/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import { menuLabelLeft } from "./harness/menuLabel";
import { parkPointer } from "./parkPointer";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const SHOTS = join(SCREENS, "menu-shortcut-hints");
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

async function boot(page: Page, theme = "dark"): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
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

test("the tab menu offers Reopen closed tab with its key after a close (#9149)", async ({
  page,
}) => {
  await boot(page);
  const ids = await page.evaluate(() => {
    const store = window.__visual.store;
    const local = { type: "local", config: {} };
    const made = ["api", "build", "logs"].map(
      (title) =>
        store.getState().addTab(title, "local", local, { contentType: "terminal" }) as string
    );
    const logs = made[2];
    const panelId = (store.getState().getAllPanels() as { id: string }[])[0].id;
    store.getState().closeTab(logs, panelId);
    return made;
  });
  await page.locator(`[data-testid="tab-${ids[1]}"]`).click({ button: "right" });
  const item = page.locator("[data-testid=tab-context-reopen-closed]");
  // It names the tab that comes back, as the empty panel's button does (#10159).
  await expect(item).toContainText("Reopen “logs”");
  await expect(shortcut(page, "tab-context-reopen-closed")).toHaveText(/T$/);
  const close = await menuLabelLeft(page, "tab-context-close");
  expect(await menuLabelLeft(page, "tab-context-reopen-closed")).toBeCloseTo(close, 0);
  // Reopen leads the close group, and the menu ends with its close rows (#9752).
  const top = async (id: string) =>
    (await page.locator(`[data-testid=${id}]`).boundingBox())?.y ?? Number.NaN;
  expect(await top("tab-context-reopen-closed")).toBeLessThan(await top("tab-context-close"));
  const lastRow = page.locator("[role=menu]").last().locator('[role^="menuitem"]').last();
  await expect(lastRow).toHaveAttribute("data-testid", "tab-context-close-all");
  await shoot(page, "tab-menu-reopen");
  await item.click();
  await expect(page.locator("[role=tab]", { hasText: "logs" })).toHaveCount(1);
});

/**
 * Open three tabs, close "logs" (and a scratch buffer after it when `scratch`),
 * and open the menu of "build".
 */
async function openMenuAfter(page: Page, scratch: boolean, theme = "dark"): Promise<void> {
  await boot(page, theme);
  const build = await page.evaluate((withScratch) => {
    const store = window.__visual.store;
    const local = { type: "local", config: {} };
    const made = ["api", "build", "logs"].map(
      (title) =>
        store.getState().addTab(title, "local", local, { contentType: "terminal" }) as string
    );
    const panelId = (store.getState().getAllPanels() as { id: string }[])[0].id;
    store.getState().closeTab(made[2], panelId);
    if (withScratch) {
      // A scratch buffer cannot come back: its close leaves a marker on top.
      store.getState().openScratchEditorTab("Output", "output.txt", "captured");
      const panels = store.getState().getAllPanels() as {
        id: string;
        tabs: { id: string; title: string }[];
      }[];
      const home = panels.find((p) => p.tabs.some((t) => t.title === "Output"))!;
      const output = home.tabs.find((t) => t.title === "Output")!;
      store.getState().closeTab(output.id, home.id);
    }
    return made[1];
  }, scratch);
  await page.locator(`[data-testid="tab-${build}"]`).click({ button: "right" });
  await page.locator("[data-testid=tab-context-reopen-closed]").waitFor();
  await parkPointer(page);
}

test.describe("at 800x600 (#10159)", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("the tab menu names the tab Reopen brings back", async ({ page }) => {
    await openMenuAfter(page, false);
    const item = page.locator("[data-testid=tab-context-reopen-closed]");
    await expect(item).toContainText("Reopen “logs”");
    await expect(item).not.toHaveAttribute("aria-disabled", "true");
    await shoot(page, "tab-menu-reopen--800x600");
  });

  test("the tab menu greys Reopen with the reason when the tab cannot come back", async ({
    page,
  }) => {
    await openMenuAfter(page, true);
    const item = page.locator("[data-testid=tab-context-reopen-closed]");
    await expect(item).toContainText("Reopen “Output”");
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveAccessibleDescription(
      /“Output” can't be reopened: it had no file to open again/
    );
    await expect(item.locator(".ui-menu__description")).toBeVisible();
    // The row keeps its place in the close group.
    const close = await menuLabelLeft(page, "tab-context-close");
    expect(await menuLabelLeft(page, "tab-context-reopen-closed")).toBeCloseTo(close, 0);
    await shoot(page, "tab-menu-reopen-unavailable--800x600");
  });
});

/**
 * The newest close cannot come back (#10160): the whole window with the tab
 * menu's greyed Reopen, then the "can't be reopened" toast its key shows, at
 * the default and the minimum window, in dark and light.
 */
for (const win of [
  { width: 1280, height: 800 },
  { width: 800, height: 600 },
] as const) {
  for (const theme of ["dark", "light"] as const) {
    const tag = `${win.width}x${win.height}--${theme}`;

    test.describe(`reopen unavailable at ${tag}`, () => {
      test.use({ viewport: win });

      test("the menu greys Reopen and the key says why in a toast", async ({ page }) => {
        await openMenuAfter(page, true, theme);
        const item = page.locator("[data-testid=tab-context-reopen-closed]");
        await expect(item).toHaveAttribute("aria-disabled", "true");
        await settle(page);
        await page.screenshot({ path: join(SHOTS, `reopen-unavailable-menu--${tag}.png`) });

        await page.keyboard.press("Escape");
        await expect(page.locator("[role=menu]")).toHaveCount(0);
        await page.keyboard.press("Alt+Shift+T");
        const toast = page.locator("[data-testid=reopen-tab-unavailable]");
        await toast.waitFor();
        // It says why, and what the next press brings back (#10178).
        await expect(toast).toContainText(
          "“Output” can't be reopened: it had no file to open again"
        );
        await expect(toast).toContainText(/again to reopen “logs”/);
        await parkPointer(page);
        await settle(page);
        await page.screenshot({ path: join(SHOTS, `reopen-unavailable-toast--${tag}.png`) });
      });
    });
  }
}

test("the tab-group chip menu shows the tab menu's icons and keys (#8362)", async ({ page }) => {
  await boot(page);
  const middle = await page.evaluate(() => {
    const store = window.__visual.store;
    const staging = store.getState().addTabGroup("Staging") as string;
    store.getState().addTabGroup("Prod");
    return staging;
  });
  await page.locator(`[data-testid="tab-group-chip-${middle}"]`).click({ button: "right" });
  await page.locator("[data-testid=tab-group-ctx-close]").waitFor();

  await expect(shortcut(page, "tab-group-ctx-rename")).toHaveText("F2");
  await expect(shortcut(page, "tab-group-ctx-new")).toHaveText(/T$/);
  await expect(shortcut(page, "tab-group-ctx-move-left")).toHaveText(/Shift\+←$/);
  await expect(shortcut(page, "tab-group-ctx-move-right")).toHaveText(/Shift\+→$/);
  await expect(shortcut(page, "tab-group-ctx-close")).toHaveText(/(W|F4)$/);
  await expect(shortcut(page, "tab-group-ctx-color")).toHaveCount(0);
  // Every item carries its icon, Close group's X included.
  for (const id of ["rename", "new", "move-left", "move-right", "color", "close"]) {
    await expect(page.locator(`[data-testid="tab-group-ctx-${id}"] svg`)).toHaveCount(1);
  }
  await shoot(page, "tab-group-menu");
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
