/**
 * The compact Settings category strip at narrow widths (#6389).
 *
 * Below 640px the Settings panel shows its categories as a row of icons. With
 * about twenty categories they do not all fit, and the strip used to scroll
 * sideways: the last icon was cut in half and the scrolled-off categories gave
 * no hint they existed. The grade: every category is either fully inside the
 * strip or listed in the trailing "More" menu, and none is partly clipped.
 *
 * At 800x600 the strip fills by whole groups and the More menu heads its rows
 * with the wide nav's groups (#9838), so no group is split between the two.
 *
 * Screenshots land in screens/settings-nav-overflow/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import { parkPointer } from "./parkPointer";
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

/** The wide nav's groups, in order (settingsRegistry's CATEGORY_GROUPS). */
const GROUPS: { label: string; categories: string[] }[] = [
  {
    label: "General",
    categories: [
      "general",
      "appearance",
      "accessibility",
      "keyboard",
      "shell-integration",
      "plugins",
      "updates",
    ],
  },
  { label: "Terminal", categories: ["terminal", "sessions", "editor"] },
  {
    label: "Connections",
    categories: ["connection-defaults", "serial", "monitoring", "external-files"],
  },
  { label: "Automation", categories: ["schedules", "local-programs"] },
  {
    label: "Security and data",
    categories: ["security", "trusted-hosts", "safety-prompts", "backup", "import"],
  },
  { label: "Advanced", categories: ["x-server", "portable"] },
];

/** The Settings tab width the narrow-settings surface check narrows to (MT-UI-54). */
const NARROW_SETTINGS = 420;
/** A Settings tab too narrow to name the active tab beside its icons. */
const VERY_NARROW_SETTINGS = 300;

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

/**
 * Narrow the Settings tab to about `width` px by widening the sidebar. The
 * sidebar stops where the terminal area keeps 320 px (#8762), so a narrower tab
 * needs a split (`panels` 2): then each px of sidebar takes half a px off the tab.
 */
async function narrowSettingsTo(page: Page, width: number, panels = 1): Promise<void> {
  const tab = (await page.locator(SETTINGS_PANEL).boundingBox())?.width ?? 0;
  const sidebar = (await page.locator("[data-testid=sidebar]").boundingBox())?.width ?? 0;
  await page.evaluate(
    (w) => {
      window.__visual.store.getState().setSidebarWidth(w);
    },
    Math.round(sidebar + (tab - width) * panels)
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

  test("the strip holds whole groups and More heads the rest by group", async ({ page }) => {
    await boot(page);
    await openSettings(page, "general");
    const state = await stripState(page);
    const inMenu = await moreMenuCategories(page);
    expect(inMenu.length, "some categories overflow into the More menu").toBeGreaterThan(0);
    for (const group of GROUPS) {
      const inStrip = group.categories.filter((c) => state.whole.includes(c));
      expect(
        inStrip.length === 0 || inStrip.length === group.categories.length,
        `${group.label} is not split between the strip and the menu`
      ).toBe(true);
    }
    // The menu's headings are the remaining groups' names, in the wide nav's order.
    const headings = await page.locator(".ui-menu__content .ui-menu__label").allTextContents();
    const expected = GROUPS.filter((g) => g.categories.some((c) => inMenu.includes(c))).map(
      (g) => g.label
    );
    expect(headings).toEqual(expected);
    await page.screenshot({ path: join(DIR, "800x600--more-open-grouped.png") });
    await page.keyboard.press("Escape");
  });

  test("a category picked from More moves into the strip as the selected tab", async ({ page }) => {
    await boot(page);
    await openSettings(page, "general");
    const inMenu = await moreMenuCategories(page);
    expect(inMenu.length, "some categories overflow into the More menu").toBeGreaterThan(0);
    const last = inMenu[inMenu.length - 1];
    await page.locator(`[data-testid=settings-more-category-${last}]`).click();
    await settle(page);
    const tab = page.locator(`[data-testid=settings-nav-${last}]`);
    await expect(tab).toHaveAttribute("aria-selected", "true");
    // #6399: the picked category shows in the strip with the tabs' underline,
    // not as a highlighted More drawn with a focus box.
    await expect(tab).toBeVisible();
    expect((await stripState(page)).clipped, "the promoted tab is whole").toEqual([]);
    await expect(page.locator(MORE)).not.toHaveAttribute("data-active", "true");
    const underline = await tab.evaluate((el) => getComputedStyle(el).borderBottomColor);
    const accent = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.color = "var(--accent-color)";
      document.body.appendChild(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    expect(underline, "the promoted tab is underlined like any selected tab").toBe(accent);
    // A mouse pick leaves no keyboard focus ring behind (:focus-visible only).
    const outline = await page.evaluate(() => {
      const el = document.activeElement;
      return el instanceof HTMLElement && el !== document.body
        ? getComputedStyle(el).outlineStyle
        : "none";
    });
    expect(outline, "no focus ring after a mouse pick").toBe("none");
    await page.screenshot({ path: join(DIR, "800x600--active-in-more.png") });

    // Opening More again marks the open category's row: ticked and highlighted.
    await page.locator(MORE).click();
    const row = page.locator(`[data-testid=settings-more-category-${last}]`);
    await expect(row).toHaveAttribute("aria-checked", "true");
    await parkPointer(page);
    const other = page.locator(`[data-testid=settings-more-category-${inMenu[0]}]`);
    const [rowBg, otherBg] = await Promise.all([
      row.evaluate((el) => getComputedStyle(el).backgroundColor),
      other.evaluate((el) => getComputedStyle(el).backgroundColor),
    ]);
    expect(rowBg, "the open category's row is highlighted").not.toBe(otherBg);
    await expect(row.locator("svg").last()).toBeVisible();
    await page.screenshot({ path: join(DIR, "800x600--more-open-active.png") });
  });

  test("the active tab shows its name next to its icon", async ({ page }) => {
    await boot(page);
    await openSettings(page, "appearance");
    const label = page.locator(
      `${SETTINGS_PANEL} [data-testid=settings-nav-appearance] .settings-nav__label`
    );
    await expect(label).toBeVisible();
    await expect(label).toHaveText("Appearance");
    const state = await stripState(page);
    expect(state.clipped, "the labelled tab leaves no icon cut off").toEqual([]);
    expect(state.whole.length, "most icons still fit beside the label").toBeGreaterThanOrEqual(6);
    await page.screenshot({ path: join(DIR, "800x600--labelled.png") });
  });

  test("the keyboard focus shows a control's name in a tooltip", async ({ page }) => {
    await boot(page);
    await openSettings(page, "general");
    await page.locator(`${SETTINGS_PANEL} [data-testid=settings-nav-general]`).focus();
    await page.keyboard.press("Tab");
    await expect(page.locator(MORE)).toBeFocused();
    await expect(page.getByRole("tooltip")).toHaveText("More categories");
  });

  test("Escape and a click outside close the More menu", async ({ page }) => {
    await boot(page);
    await openSettings(page, "general");
    const menu = page.locator("[data-testid^=settings-more-category-]").first();
    await page.locator(MORE).click();
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await page.locator(MORE).click();
    await expect(menu).toBeVisible();
    await page.mouse.click(400, 500);
    await expect(menu).toHaveCount(0);
  });

  test("a search that matches a category in More points at More", async ({ page }) => {
    await boot(page);
    await openSettings(page, "general");
    const inMenu = await moreMenuCategories(page);
    await page.keyboard.press("Escape");
    const target = inMenu[inMenu.length - 1];
    const label = await page
      .locator(`${SETTINGS_PANEL} [data-testid=settings-nav-${target}]`)
      .getAttribute("aria-label");
    await page.locator(`${SETTINGS_PANEL} [aria-label="Search settings"]`).fill(label ?? "");
    await settle(page);
    await expect(page.locator(MORE)).not.toHaveClass(/settings-nav__item--dimmed/);
    await page.locator(MORE).click();
    await expect(page.locator(`[data-testid=settings-more-category-${target}]`)).not.toHaveClass(
      /settings-nav__more-item--dimmed/
    );
  });
});

test.describe("compact settings strip in a short window", () => {
  test.use({ viewport: { width: 800, height: 500 } });

  test("the More menu fits the window and scrolls to its last item", async ({ page }) => {
    await boot(page);
    await openSettings(page, "general");
    const inMenu = await moreMenuCategories(page);
    expect(inMenu.length).toBeGreaterThan(0);
    const content = page.locator(".ui-menu__content");
    const box = await content.boundingBox();
    expect(box, "the menu is open").not.toBeNull();
    expect(box!.y, "the menu starts inside the window").toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height, "the menu ends inside the window").toBeLessThanOrEqual(500);
    await expect(content.locator(".ui-menu__label").first()).toBeVisible();
    await page.screenshot({ path: join(DIR, "800x500--more-open.png") });
    const lastItem = page.locator(
      `[data-testid=settings-more-category-${inMenu[inMenu.length - 1]}]`
    );
    await lastItem.scrollIntoViewIfNeeded();
    await expect(lastItem).toBeInViewport();
    const itemBox = await lastItem.boundingBox();
    expect(itemBox!.y + itemBox!.height).toBeLessThanOrEqual(box!.y + box!.height + 1);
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

  test("an unlabelled icon names itself in a tooltip on keyboard focus", async ({ page }) => {
    await boot(page);
    // The settings tab opens in the new right-hand panel of the split.
    await page.evaluate(() => window.__visual.store.getState().splitPanel("horizontal"));
    await openSettings(page, "general");
    await narrowSettingsTo(page, VERY_NARROW_SETTINGS, 2);
    await page.locator(`${SETTINGS_PANEL} [data-testid=settings-nav-general]`).focus();
    await page.keyboard.press("ArrowRight");
    const tab = page.locator(`${SETTINGS_PANEL} [data-testid=settings-nav-appearance]`);
    await expect(tab).toBeFocused();
    await expect(tab.locator(".settings-nav__label")).toBeHidden();
    await expect(page.getByRole("tooltip")).toHaveText("Appearance");
    await page.screenshot({ path: join(DIR, `narrow-${VERY_NARROW_SETTINGS}--tooltip.png`) });
  });
});
