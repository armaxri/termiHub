/**
 * #6660: a menu fits the window. At the minimum window (800x600) the file
 * row menu used to run off the bottom: "Create symlink…" was half visible,
 * Delete could not be seen and nothing showed that the menu scrolls. The
 * shared menu surfaces (ui/Menu.tsx) now keep a margin to the window edge,
 * open on the side with more room, cap their height to the room there and
 * show a "more" cue at an edge that has hidden items.
 *
 * Checked in the rendered app, for the row "…" dropdown and the right-click
 * context menu, on a row near the top and one near the bottom of the list:
 * the menu lies inside the window, every item can be scrolled fully into view
 * inside it, and a menu that scrolls says so.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts menuFit --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const WINDOW = { width: 800, height: 600 };
/** The margin a menu keeps to the window edge (Menu.tsx `MENU_COLLISION_PADDING`). */
const EDGE = 8;

test.use({ viewport: WINDOW });

const STAMP = "2026-11-30T09:15:00Z";
/** Files with a Unix mode, so the row menu offers chmod/chown/symlink too. */
const NAMES = Array.from({ length: 40 }, (_, i) => `file-${String(i + 1).padStart(2, "0")}.txt`);
const LISTING = NAMES.map((name) => ({
  name,
  path: `/home/visual/${name}`,
  isDirectory: false,
  size: 1024,
  modified: STAMP,
  permissions: "-rw-r--r--",
  writable: true,
  isSymlink: false,
  symlinkTarget: null,
}));

const SCENARIO: VisualScenario = {
  terminal: true,
  fileListing: true,
  answers: { local_list_dir: LISTING },
};

const MENU = "[role=menu]";
const row = (name: string) => `[data-testid='file-row-${name}']`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot with a local terminal and show its listing in the Files sidebar. */
async function openFiles(page: Page): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
  await page.evaluate(() => {
    window.__visual.store
      .getState()
      .addTab("Shell", "local", { type: "local", config: {} }, { contentType: "terminal" });
  });
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== "files" || state.sidebarCollapsed) state.setSidebarView("files");
  });
  await page.locator(row(NAMES[0])).waitFor();
}

/**
 * A rendered row fully inside the window (above the status bar): the lowest
 * one, or the one nearest the middle, where a long menu fits neither below
 * nor above it.
 */
async function visibleRow(page: Page, where: "lowest" | "middle"): Promise<string> {
  const name = await page.evaluate(
    ({ names, bottom, where }) => {
      let best: string | null = null;
      let bestScore = Infinity;
      for (const n of names) {
        const el = document.querySelector(`[data-testid='file-row-${n}']`);
        const r = el?.getBoundingClientRect();
        if (!r || r.height === 0 || r.top <= 0 || r.bottom > bottom) continue;
        const score =
          where === "lowest" ? -r.top : Math.abs(r.top + r.height / 2 - window.innerHeight / 2);
        if (score < bestScore) {
          bestScore = score;
          best = n;
        }
      }
      return best;
    },
    { names: NAMES, bottom: WINDOW.height - 30, where }
  );
  if (!name) throw new Error("no row is visible");
  return name;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the menu's scrollport lies and whether it scrolls. */
async function menuState(menu: Locator) {
  return menu.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const clipTop = r.top + parseFloat(style.borderTopWidth);
    const clipBottom = r.bottom - parseFloat(style.borderBottomWidth);
    /** The cue's box toward `dir` while it shows, else null. */
    const cueBox = (dir: string) => {
      const node = el.querySelector(`[data-scroll-cue=${dir}]`);
      if (!node) return null;
      const s = getComputedStyle(node);
      const b = node.getBoundingClientRect();
      const shown = s.display !== "none" && s.visibility !== "hidden" && b.height > 0;
      return shown ? { top: b.top, bottom: b.bottom } : null;
    };
    const up = cueBox("up");
    const down = cueBox("down");
    return {
      box: { x: r.left, y: r.top, width: r.width, height: r.height },
      clipTop,
      clipBottom,
      scrolls: el.scrollHeight > el.clientHeight + 1,
      atTop: el.scrollTop <= 1,
      cueUp: up !== null,
      cueDown: down !== null,
      // The rows a showing cue covers are not visible: the cue's edge bounds them.
      visibleTop: up ? up.bottom : clipTop,
      visibleBottom: down ? down.top : clipBottom,
    };
  });
}

/**
 * The menu lies inside the window, every item can be brought fully into view
 * inside it, and a menu with hidden items shows a cue toward them.
 */
async function expectFits(page: Page, label: string): Promise<Box> {
  const menu = page.locator(MENU).first();
  await menu.waitFor();
  await settle(page);
  const start = await menuState(menu);
  const { box } = start;
  expect(box.y, `${label}: menu top inside the window`).toBeGreaterThanOrEqual(EDGE - 0.5);
  expect(box.y + box.height, `${label}: menu bottom inside the window`).toBeLessThanOrEqual(
    WINDOW.height - EDGE + 0.5
  );
  expect(box.x, `${label}: menu left inside the window`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${label}: menu right inside the window`).toBeLessThanOrEqual(
    WINDOW.width
  );

  // A menu that scrolls says so at the edge with hidden items.
  expect(start.atTop, `${label}: opens scrolled to the top`).toBe(true);
  expect(start.cueUp, `${label}: no "more above" cue at the top`).toBe(false);
  expect(start.cueDown, `${label}: "more below" cue shows when items are hidden`).toBe(
    start.scrolls
  );

  const items = menu.locator("[role=menuitem]");
  const count = await items.count();
  expect(count, `${label}: the menu has items`).toBeGreaterThan(5);
  for (let i = 0; i < count; i++) {
    const item = items.nth(i);
    await item.evaluate((el) => el.scrollIntoView({ block: "nearest" }));
    await settle(page);
    const ib = await item.boundingBox();
    const now = await menuState(menu);
    const name = (await item.textContent())?.trim();
    expect(ib, `${label}: item ${name} has a box`).not.toBeNull();
    expect(ib!.y, `${label}: ${name} top visible in the menu`).toBeGreaterThanOrEqual(
      now.visibleTop - 0.5
    );
    expect(ib!.y + ib!.height, `${label}: ${name} bottom visible in the menu`).toBeLessThanOrEqual(
      now.visibleBottom + 0.5
    );
    expect(ib!.y + ib!.height, `${label}: ${name} inside the window`).toBeLessThanOrEqual(
      WINDOW.height
    );
  }
  // Scrolled to the end, the cue flips: hidden items now lie above.
  const end = await menuState(menu);
  if (start.scrolls) {
    expect(end.cueUp, `${label}: "more above" cue at the end`).toBe(true);
    expect(end.cueDown, `${label}: no "more below" cue at the end`).toBe(false);
  }
  return box;
}

async function shoot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(SCREENS, "menu-fit", `${name}--800x600.png`) });
}

test.describe("menus fit the minimum window (#6660)", () => {
  test("the row … menu near the top of the list", async ({ page }) => {
    await openFiles(page);
    const name = NAMES[0];
    await page.locator(row(name)).hover();
    await page.locator(`[data-testid='file-row-menu-${name}']`).click();
    await expectFits(page, "row menu, top row");
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "row-menu-top");
  });

  test("the row … menu near the bottom of the window", async ({ page }) => {
    await openFiles(page);
    const name = await visibleRow(page, "lowest");
    await page.locator(row(name)).hover();
    await page.locator(`[data-testid='file-row-menu-${name}']`).click();
    await expectFits(page, "row menu, bottom row");
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "row-menu-bottom");
  });

  test("the row … menu in the middle of the window scrolls and says so", async ({ page }) => {
    await openFiles(page);
    const name = await visibleRow(page, "middle");
    await page.locator(row(name)).hover();
    await page.locator(`[data-testid='file-row-menu-${name}']`).click();
    await expectFits(page, "row menu, middle row");
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "row-menu-middle");
  });

  test("the right-click menu in the middle of the window", async ({ page }) => {
    await openFiles(page);
    await page.locator(row(await visibleRow(page, "middle"))).click({ button: "right" });
    await expectFits(page, "context menu, middle row");
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "context-menu-middle");
  });

  test("the right-click menu near the top of the list", async ({ page }) => {
    await openFiles(page);
    await page.locator(row(NAMES[0])).click({ button: "right" });
    await expectFits(page, "context menu, top row");
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "context-menu-top");
  });

  test("the right-click menu near the bottom opens above the pointer", async ({ page }) => {
    await openFiles(page);
    const target = page.locator(row(await visibleRow(page, "lowest")));
    const rb = (await target.boundingBox())!;
    const pointerY = rb.y + rb.height / 2;
    await target.click({ button: "right", position: { x: 20, y: rb.height / 2 } });
    const box = await expectFits(page, "context menu, bottom row");
    // More room above the pointer than below: the menu grows upward from it.
    expect(box.y + box.height, "the menu ends at the pointer").toBeLessThanOrEqual(pointerY + 2);
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "context-menu-bottom");
  });
});
