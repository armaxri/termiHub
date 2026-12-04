/**
 * The compact Settings category strip at narrow widths (#6389).
 *
 * Below 640px the Settings panel shows its categories as a row of icons. With
 * about twenty categories they do not all fit, and the strip used to scroll
 * sideways: the last icon was cut in half and the scrolled-off categories gave
 * no hint they existed. The grade: every category is either fully inside the
 * strip or listed in the trailing "More" menu, and none is partly clipped.
 *
 * Screenshots land in screens/settings-nav-overflow/ for human review.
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

const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";
const STRIP = `${SETTINGS_PANEL} .settings-nav--compact`;
const MORE = `${SETTINGS_PANEL} [data-testid=settings-more-categories]`;
const DIR = join(SCREENS, "settings-nav-overflow");

/** The Settings tab width the narrow-settings surface check narrows to (MT-UI-54). */
const NARROW_SETTINGS = 420;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page): Promise<void> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await settle(page);
}

async function openSettings(page: Page, category: string): Promise<void> {
  await page.evaluate((cat) => {
    void window.__visual.store.getState().openSettingsTab({ category: cat });
  }, category);
  await page.locator(SETTINGS_PANEL).waitFor();
  await expect(page.locator(".settings-panel__lazy-fallback")).toHaveCount(0);
  await settle(page);
}

/** Narrow the Settings tab to about `width` px by widening the sidebar. */
async function narrowSettingsTo(page: Page, width: number): Promise<void> {
  const tab = (await page.locator(SETTINGS_PANEL).boundingBox())?.width ?? 0;
  const sidebar = (await page.locator("[data-testid=sidebar]").boundingBox())?.width ?? 0;
  await page.evaluate(
    (w) => {
      window.__visual.store.getState().setSidebarWidth(w);
    },
    Math.round(sidebar + tab - width)
  );
  await settle(page);
  const narrowed = (await page.locator(SETTINGS_PANEL).boundingBox())?.width ?? 0;
  expect(Math.abs(narrowed - width), `settings tab is ${narrowed}px wide`).toBeLessThan(20);
}

interface StripState {
  /** Every category the strip holds, in order. */
  all: string[];
  /** Categories shown whole inside the strip. */
  whole: string[];
  /** Categories shown but partly cut off by the strip's edge, with their overhang. */
  clipped: string[];
  /** Whether the strip scrolls sideways. */
  scrolls: boolean;
}

/** Which categories the compact strip shows whole, cut off, or not at all. */
async function stripState(page: Page): Promise<StripState> {
  return page.locator(STRIP).evaluate((strip) => {
    // What the user sees of the strip: its box, clipped by every ancestor that
    // clips its overflow.
    const view = strip.getBoundingClientRect();
    let left = view.left;
    let right = view.right;
    for (let el = strip.parentElement; el; el = el.parentElement) {
      if (getComputedStyle(el).overflowX === "visible") continue;
      const r = el.getBoundingClientRect();
      left = Math.max(left, r.left);
      right = Math.min(right, r.right);
    }
    right = Math.min(right, window.innerWidth);
    const state = {
      all: [] as string[],
      whole: [] as string[],
      clipped: [] as string[],
      scrolls: strip.scrollWidth > strip.clientWidth + 1,
    };
    const tabs = strip.querySelectorAll<HTMLElement>('[role="tab"][data-testid^="settings-nav-"]');
    for (const tab of tabs) {
      const id = (tab.dataset.testid ?? "").replace("settings-nav-", "");
      state.all.push(id);
      if (tab.getClientRects().length === 0) continue; // not shown
      const r = tab.getBoundingClientRect();
      if (r.left >= left - 0.5 && r.right <= right + 0.5) state.whole.push(id);
      else
        state.clipped.push(
          `${id} (${Math.round(r.left)}..${Math.round(r.right)} in ${Math.round(left)}..${Math.round(right)})`
        );
    }
    return state;
  });
}

/** The categories the "More" menu lists; empty when the strip has no More button. */
async function moreMenuCategories(page: Page): Promise<string[]> {
  const more = page.locator(MORE);
  if ((await more.count()) === 0) return [];
  await more.click();
  const items = page.locator("[data-testid^=settings-more-category-]");
  await items.first().waitFor();
  const ids = (
    await items.evaluateAll((els) => els.map((el) => el.getAttribute("data-testid") ?? ""))
  ).map((id) => id.replace("settings-more-category-", ""));
  return ids;
}

/** Every category is whole in the strip or in the More menu; none is cut off. */
async function gradeStrip(page: Page, where: string): Promise<void> {
  await page.locator(STRIP).waitFor();
  const state = await stripState(page);
  await page.screenshot({ path: join(DIR, `${where}.png`) });
  expect(state.all.length, "the strip holds every category").toBeGreaterThan(10);
  expect(state.clipped, `${where}: no category is cut off by the strip's edge`).toEqual([]);
  expect(state.scrolls, `${where}: the strip does not scroll sideways`).toBe(false);

  const inMenu = await moreMenuCategories(page);
  if (inMenu.length > 0) await page.screenshot({ path: join(DIR, `${where}--more-open.png`) });
  expect(
    [...state.whole, ...inMenu],
    `${where}: each category is in the strip or the More menu, once and in order`
  ).toEqual(state.all);
  if (inMenu.length > 0) await page.keyboard.press("Escape");
}

test.describe("compact settings strip at 800x600", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("every category is whole in the strip or in the More menu", async ({ page }) => {
    await boot(page);
    await openSettings(page, "general");
    await gradeStrip(page, "800x600");
  });

  test("a category in the More menu opens and marks More as selected", async ({ page }) => {
    await boot(page);
    await openSettings(page, "general");
    const inMenu = await moreMenuCategories(page);
    expect(inMenu.length, "some categories overflow into the More menu").toBeGreaterThan(0);
    const last = inMenu[inMenu.length - 1];
    await page.locator(`[data-testid=settings-more-category-${last}]`).click();
    await settle(page);
    await expect(page.locator(MORE)).toHaveAttribute("data-active", "true");
    await expect(page.locator(`[data-testid=settings-nav-${last}]`)).toHaveAttribute(
      "aria-selected",
      "true"
    );
    await page.screenshot({ path: join(DIR, "800x600--active-in-more.png") });
    // Opening it again shows the open category as the chosen one.
    await page.locator(MORE).click();
    await expect(page.locator(`[data-testid=settings-more-category-${last}]`)).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });
});

test.describe("compact settings strip in a narrow settings tab", () => {
  test.use({ viewport: { width: 1024, height: 700 } });

  test("every category is whole in the strip or in the More menu", async ({ page }) => {
    await boot(page);
    await openSettings(page, "general");
    await narrowSettingsTo(page, NARROW_SETTINGS);
    await gradeStrip(page, `narrow-${NARROW_SETTINGS}`);
  });
});
