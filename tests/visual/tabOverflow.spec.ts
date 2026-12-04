/**
 * #6393: a full tab strip is more than a sideways scroller. With ten
 * long-named tabs at 800x600 (about four fit), this checks that the active tab
 * is scrolled fully into view (not under a fade), that edge fades mark the
 * sides with tabs scrolled off, that a "N more" button lists every tab and
 * switches to the one picked, and that a vertical mouse wheel scrolls the strip
 * sideways.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    /** What the harness exposes (see harness/boot.ts). */
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "tab-overflow");
const TITLES = Array.from(
  { length: 10 },
  (_, i) => `Production database replica eu-central ${i + 1}`
);

test.use({ viewport: { width: 800, height: 600 } });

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

async function addTabs(page: Page, titles: string[]): Promise<string[]> {
  const ids = await page.evaluate(
    (all) =>
      all.map(
        (title) =>
          window.__visual.store
            .getState()
            .addTab(
              title,
              "local",
              { type: "local", config: {} },
              { contentType: "terminal" }
            ) as string
      ),
    titles
  );
  await settle(page);
  return ids;
}

/** How the given tab sits in the strip's visible area, and which fades show. */
async function measure(page: Page, tabId: string) {
  // Let any smooth scroll finish before measuring.
  await page.waitForTimeout(400);
  await settle(page);
  return page.evaluate((id) => {
    const bar = document.querySelector<HTMLElement>("[data-testid=tab-bar]")!;
    // The scrolling viewport inside the bar (the bar itself before #6393).
    const scroller =
      bar.querySelector<HTMLElement>("[data-testid=tab-bar-scroller]") ?? (bar as HTMLElement);
    const view = scroller.getBoundingClientRect();
    const tab = document.querySelector<HTMLElement>(`[data-testid="tab-${id}"]`)!;
    const r = tab.getBoundingClientRect();
    const fade = (side: "start" | "end") => {
      const el = bar.querySelector<HTMLElement>(`[data-testid=tab-bar-fade-${side}]`);
      if (!el) return { shown: false, width: 0 };
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        shown: style.display !== "none" && Number(style.opacity) > 0 && rect.width > 0,
        width: rect.width,
        left: rect.left,
        right: rect.right,
      };
    };
    return {
      tab: { left: r.left, right: r.right },
      view: { left: view.left, right: view.right },
      scrollLeft: scroller.scrollLeft,
      overflows: scroller.scrollWidth > scroller.clientWidth + 1,
      start: fade("start"),
      end: fade("end"),
    };
  }, tabId);
}

/**
 * The tab lies wholly inside the visible strip. The edge fades are narrower
 * than a tab's padding and the strip rests at tab boundaries (#6403 review),
 * so a tab at either edge is whole even under a fade.
 */
function expectFullyVisible(m: Awaited<ReturnType<typeof measure>>, what: string): void {
  const left = m.view.left;
  const right = m.view.right;
  expect(m.tab.left, `${what}: left edge hidden`).toBeGreaterThanOrEqual(left - 1);
  expect(m.tab.right, `${what}: right edge hidden`).toBeLessThanOrEqual(right + 1);
}

test("a full strip keeps the active tab in view and offers the rest in a list", async ({
  page,
}) => {
  mkdirSync(DIR, { recursive: true });
  await boot(page, { terminal: true });
  const ids = await addTabs(page, TITLES);
  const last = ids[ids.length - 1];
  const first = ids[0];

  const atEnd = await measure(page, last);
  await page.screenshot({ path: join(DIR, "tab-strip--800x600--end.png") });
  expect(atEnd.overflows, "ten long tabs overflow an 800px strip").toBe(true);
  // A new tab becomes active and is scrolled into view.
  expectFullyVisible(atEnd, "newest (active) tab");
  expect(atEnd.start.shown, "tabs scrolled off the left are marked by a fade").toBe(true);
  expect(atEnd.end.shown, "nothing is scrolled off the right").toBe(false);

  const more = page.locator("[data-testid=tab-bar-more]");
  await expect(more, "an overflowing strip has a tab-list button").toBeVisible();
  await expect(more).toHaveText(/\d+ more/);

  // Activating a far-away tab (shortcut / palette path: the store) scrolls it in.
  await page.evaluate(
    ([tabId]) => {
      const tab = document.querySelector(`[data-testid="tab-${tabId}"]`)!;
      const panel = tab.closest<HTMLElement>("[data-testid^=panel-content-]")!;
      const panelId = panel.dataset.testid!.slice("panel-content-".length);
      window.__visual.store.getState().setActiveTab(tabId, panelId);
    },
    [first]
  );
  const atStart = await measure(page, first);
  expectFullyVisible(atStart, "first tab after activation");
  expect(atStart.end.shown, "tabs scrolled off the right are marked by a fade").toBe(true);
  expect(atStart.start.shown).toBe(false);

  // An inactive tab shows its close button on hover, in the room it always
  // keeps, so its title's end stays readable (#6403 review).
  const neighbour = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>("[data-testid=tab-bar-scroller]")!;
    const view = scroller.getBoundingClientRect();
    const tab = Array.from(scroller.querySelectorAll<HTMLElement>("[role=tab]")).find((t) => {
      const r = t.getBoundingClientRect();
      return (
        t.getAttribute("aria-selected") !== "true" && r.left >= view.left && r.right <= view.right
      );
    })!;
    return tab.dataset.testid!;
  });
  await page.locator(`[data-testid="${neighbour}"]`).hover();
  const close = page.locator(`[data-testid="${neighbour}"] .tab__close`);
  await expect(close).toHaveCSS("opacity", "1");
  const hovered = await page.evaluate((testId) => {
    const tab = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
    const tail = tab.querySelector<HTMLElement>(".tab__title-tail")!.getBoundingClientRect();
    const x = tab.querySelector<HTMLElement>(".tab__close")!.getBoundingClientRect();
    return { tailRight: tail.right, closeLeft: x.left };
  }, neighbour);
  expect(hovered.tailRight, "the close button covers the title's end").toBeLessThanOrEqual(
    hovered.closeLeft + 0.5
  );
  await page.screenshot({ path: join(DIR, "tab-strip--800x600--hover.png") });

  // A vertical wheel over the strip scrolls it sideways.
  const box = (await page.locator("[data-testid=tab-bar]").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  const wheeled = await measure(page, first);
  expect(wheeled.scrollLeft, "the wheel scrolled the strip").toBeGreaterThan(atStart.scrollLeft);

  // The list names every tab, marks the current one, and switches on pick;
  // opening it brings the ticked (active) tab back into view (#6403 review).
  await more.click();
  expectFullyVisible(await measure(page, first), "the ticked tab while the list is open");
  const menu = page.locator("[data-testid=tab-bar-more-menu]");
  await expect(menu).toBeVisible();
  for (const title of TITLES) {
    await expect(menu.getByText(title, { exact: true })).toBeVisible();
  }
  await expect(page.locator(`[data-testid="tab-bar-more-item-${first}"]`)).toHaveAttribute(
    "aria-checked",
    "true"
  );
  await page.screenshot({ path: join(DIR, "tab-strip--800x600--list.png") });
  const target = ids[6];
  await page.locator(`[data-testid="tab-bar-more-item-${target}"]`).click();
  await expect(page.locator(`[data-testid="tab-${target}"]`)).toHaveAttribute(
    "aria-selected",
    "true"
  );
  const picked = await measure(page, target);
  expectFullyVisible(picked, "tab picked from the list");
  await page.screenshot({ path: join(DIR, "tab-strip--800x600--picked.png") });
});

test("a strip that fits shows neither fades nor the tab-list button", async ({ page }) => {
  await boot(page, { terminal: true });
  const ids = await addTabs(page, ["zsh", "ops@build"]);
  const m = await measure(page, ids[0]);
  expect(m.overflows).toBe(false);
  expect(m.start.shown).toBe(false);
  expect(m.end.shown).toBe(false);
  await expect(page.locator("[data-testid=tab-bar-more]")).toHaveCount(0);
});
