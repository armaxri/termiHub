/**
 * #6393: a full tab strip is more than a sideways scroller. With ten
 * long-named tabs at 800x600 (about four fit), this checks that the active tab
 * is scrolled fully into view (not under a fade), that edge fades mark the
 * sides with tabs scrolled off, that a "N more" button lists every tab and
 * switches to the one picked, and that a vertical mouse wheel scrolls the strip
 * sideways.
 *
 * #6410: the list puts the tabs not in view first, under the button's own
 * "N more"; a connected row shows only its dot; a list of 15 tabs or more has
 * a filter field; the button is a solid end of the strip behind a separator;
 * whole tabs share the strip's width (no gap before "N more"); every inactive
 * tab has one text colour, hovered or not; and the active tab stays in view
 * when the strip is resized.
 *
 * #6443: a narrow strip's button reads "+N", and its tabs keep a word with
 * their number.
 *
 * #6635: a keyboard-focused tab's ring is drawn inside the tab in every theme,
 * so the strip's overflow cannot clip it, and focusing a tab moves no widths.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { darkTheme } from "../../app/src/themes/dark";
import { highContrastDarkTheme } from "../../app/src/themes/high-contrast-dark";
import { highContrastLightTheme } from "../../app/src/themes/high-contrast-light";
import { lightTheme } from "../../app/src/themes/light";
import { solarizedDarkTheme } from "../../app/src/themes/solarized-dark";
import { solarizedLightTheme } from "../../app/src/themes/solarized-light";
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

  // Whole tabs share the strip: no tab-sized gap before "N more" (#6410).
  const gap = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>("[data-testid=tab-bar-scroller]")!;
    const box = scroller.getBoundingClientRect();
    const inset = /inset\(\s*\S+\s+([\d.]+)px\s+\S+\s+([\d.]+)px/u.exec(scroller.style.clipPath);
    const left = box.left + (inset ? parseFloat(inset[2]) : 0);
    const right = box.right - (inset ? parseFloat(inset[1]) : 0);
    const whole = Array.from(scroller.querySelectorAll<HTMLElement>("[role=tab]"))
      .map((t) => t.getBoundingClientRect())
      .filter((r) => r.left >= left - 1 && r.right <= right + 1);
    return { empty: box.right - Math.max(...whole.map((r) => r.right)), count: whole.length };
  });
  expect(gap.count, "three whole tabs fit").toBeGreaterThanOrEqual(3);
  expect(gap.empty, "room left empty before the tab-list button").toBeLessThanOrEqual(gap.count);

  // The button is a solid end of the strip behind a separator (#6410).
  const button = await more.evaluate((el) => {
    const style = getComputedStyle(el);
    return { background: style.backgroundColor, separator: style.borderLeftWidth };
  });
  expect(button.background, "the button has a solid background").not.toBe("rgba(0, 0, 0, 0)");
  expect(button.separator, "a separator sets the button off the tabs").toBe("1px");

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
  // One rule for inactive tabs (#6410): the same colour hovered or not, never
  // the active tab's, and never dimmed by opacity.
  const colours = async () =>
    page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>("[data-testid=tab-bar-scroller] [role=tab]")
      ).map((t) => ({
        id: t.dataset.testid!,
        active: t.getAttribute("aria-selected") === "true",
        title: getComputedStyle(t.querySelector(".tab__title")!).color,
        opacity: getComputedStyle(t).opacity,
      }))
    );
  const before = await colours();
  const inactive = new Set(before.filter((t) => !t.active).map((t) => t.title));
  expect([...inactive], "inactive tabs share one colour").toHaveLength(1);
  await page.locator(`[data-testid="${neighbour}"]`).hover();
  const during = await colours();
  const activeColour = during.find((t) => t.active)!.title;
  const hoveredColour = during.find((t) => t.id === neighbour)!.title;
  expect(hoveredColour, "a hovered inactive tab looks active").not.toBe(activeColour);
  for (const t of during) expect(t.opacity, `${t.id} is dimmed by opacity`).toBe("1");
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
  // The tabs not in view come first, under the button's own count (#6410).
  const listed = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>("[data-testid=tab-bar-scroller]")!;
    const box = scroller.getBoundingClientRect();
    const inView = new Set(
      Array.from(scroller.querySelectorAll<HTMLElement>("[role=tab]"))
        .filter((t) => {
          const r = t.getBoundingClientRect();
          return r.left >= box.left - 1 && r.right <= box.right + 1;
        })
        .map((t) => t.dataset.testid!.slice("tab-".length))
    );
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>("[data-testid^=tab-bar-more-item-]")
    ).map((r) => r.dataset.testid!.slice("tab-bar-more-item-".length));
    // What a row shows beside its title, without visually hidden text.
    const states = Array.from(document.querySelectorAll<HTMLElement>(".tab-list-menu__state")).map(
      (el) => {
        const copy = el.cloneNode(true) as HTMLElement;
        copy.querySelectorAll(".sr-only").forEach((n) => n.remove());
        return copy.textContent ?? "";
      }
    );
    return {
      rows,
      inView: rows.map((id) => inView.has(id)),
      label: document.querySelector("[data-testid=tab-bar-more-hidden-label]")?.textContent,
      states,
    };
  });
  const hiddenRows = listed.inView.indexOf(true);
  expect(hiddenRows, "tabs not in view are listed first").toBeGreaterThan(0);
  expect(listed.inView.slice(hiddenRows).every(Boolean), "then the tabs in view").toBe(true);
  expect(listed.label, "the group is headed by the button's count").toBe(`${hiddenRows} more`);
  await expect(more).toHaveText(`${hiddenRows} more`);
  // Every tab is connected: the dot says so, without "Connected" on each row.
  expect(listed.states.filter((t) => t.trim() !== "")).toEqual([]);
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

  // The window narrows: the strip re-lays out and keeps the active tab in
  // view (#6410), not only right after it was picked.
  await page.setViewportSize({ width: 640, height: 600 });
  expectFullyVisible(await measure(page, target), "the active tab after a resize");
  await page.screenshot({ path: join(DIR, "tab-strip--640x600--resized.png") });
  // A narrow strip (#6443): the button shrinks to "+N" and a tab whose start
  // every tab shares keeps a word with its number (`…central 7`, not `…7`).
  const shown = await more.evaluate((el: HTMLElement) => {
    const count = el.querySelector<HTMLElement>(".tab-bar__more-count")!;
    const plus = getComputedStyle(count, "::before").content.replace(/"/gu, "");
    return `${plus}${el.innerText.trim()}`;
  });
  expect(shown).toMatch(/^\+\d+$/u);
  const tails = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>("[data-testid=tab-bar-scroller]")!;
    const view = scroller.getBoundingClientRect();
    return Array.from(scroller.querySelectorAll<HTMLElement>("[role=tab]"))
      .filter((t) => {
        const r = t.getBoundingClientRect();
        return r.left >= view.left - 1 && r.right <= view.right + 1;
      })
      .map((t) => t.querySelector(".tab__title-tail")?.textContent ?? "");
  });
  for (const tail of tails) expect(tail, `the tail "${tail}" has no word`).toMatch(/\p{L}/u);
});

test("a long tab list can be filtered (#6410)", async ({ page }) => {
  mkdirSync(DIR, { recursive: true });
  await boot(page, { terminal: true });
  const titles = Array.from({ length: 16 }, (_, i) => `Production database replica ${i + 1}`);
  const ids = await addTabs(page, titles);
  await page.locator("[data-testid=tab-bar-more]").click();
  const field = page.locator("[data-testid=tab-bar-more-filter]");
  await expect(field, "15 tabs or more have a filter field").toBeVisible();
  await expect(field).toBeFocused();
  await field.fill("replica 12");
  await expect(page.locator("[data-testid^=tab-bar-more-item-]")).toHaveCount(1);
  await expect(page.locator(`[data-testid="tab-bar-more-item-${ids[11]}"]`)).toBeVisible();
  await page.screenshot({ path: join(DIR, "tab-list--filtered.png") });
});

test("a strip that fits shows neither fades nor the tab-list button", async ({ page }) => {
  await boot(page, { terminal: true });
  const ids = await addTabs(page, ["Zsh", "ops@build"]);
  const m = await measure(page, ids[0]);
  expect(m.overflows).toBe(false);
  expect(m.start.shown).toBe(false);
  expect(m.end.shown).toBe(false);
  await expect(page.locator("[data-testid=tab-bar-more]")).toHaveCount(0);
});

/** `#rrggbb` as the `rgb(r, g, b)` string getComputedStyle reports. */
function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

const RING_THEMES = [
  darkTheme,
  lightTheme,
  solarizedDarkTheme,
  solarizedLightTheme,
  highContrastDarkTheme,
  highContrastLightTheme,
];

for (const theme of RING_THEMES) {
  test(`a focused tab shows its whole ring inside the strip (${theme.id}, #6635)`, async ({
    page,
  }) => {
    mkdirSync(DIR, { recursive: true });
    await boot(page, { terminal: true });
    await page.evaluate((t) => window.__visual.applyTheme(t), theme.id);
    const ids = await addTabs(page, ["Zsh", "ops@build", "build-server"]);
    const widths = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>("[role=tab]")).map(
          (t) => t.getBoundingClientRect().width
        )
      );
    const before = await widths();
    // Keyboard focus on the first tab (its left edge is the scroller's), so
    // :focus-visible matches.
    await page.locator(`[data-testid="tab-${ids[2]}"]`).focus();
    await page.keyboard.press("Home");
    const first = page.locator(`[data-testid="tab-${ids[0]}"]`);
    await expect(first).toBeFocused();
    await settle(page);
    const ring = await first.evaluate((el) => {
      const cs = getComputedStyle(el);
      const scroller = document
        .querySelector<HTMLElement>("[data-testid=tab-bar-scroller]")!
        .getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const offset = parseFloat(cs.outlineOffset);
      const width = parseFloat(cs.outlineWidth);
      // The outline's outer edge: the border box grown by offset + width.
      const grow = offset + width;
      return {
        style: cs.outlineStyle,
        width,
        offset,
        color: cs.outlineColor,
        shadow: cs.boxShadow,
        inside:
          box.left - grow >= scroller.left - 0.5 &&
          box.top - grow >= scroller.top - 0.5 &&
          box.right + grow <= scroller.right + 0.5 &&
          box.bottom + grow <= scroller.bottom + 0.5,
      };
    });
    const expectedWidth = theme.highContrast ? 3 : 2;
    expect(ring.style).toBe("solid");
    expect(ring.width).toBe(expectedWidth);
    expect(ring.color).toBe(rgb(theme.colors.focusBorder));
    expect(ring.offset, "the ring is pulled inside the tab").toBe(-expectedWidth);
    expect(ring.shadow, "no outer shadow ring for the strip to clip").toBe("none");
    expect(ring.inside, "the whole ring lies within the strip's scroller").toBe(true);
    expect(await widths(), "focus moves no tab widths").toEqual(before);
    await page
      .locator("[data-testid=tab-bar]")
      .screenshot({ path: join(DIR, `tab-focus-ring--${theme.id}.png`), animations: "disabled" });
  });
}

/**
 * Where the strip shows tabs: the scroller's box less its whole-tab clip, and
 * the "N more" count beside it.
 */
async function stripView(page: Page) {
  await page.waitForTimeout(400);
  await settle(page);
  return page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>("[data-testid=tab-bar-scroller]")!;
    const box = scroller.getBoundingClientRect();
    const inset = /inset\(\s*\S+\s+([\d.]+)px\s+\S+\s+([\d.]+)px/u.exec(scroller.style.clipPath);
    const left = box.left + (inset ? parseFloat(inset[2]) : 0);
    const right = box.right - (inset ? parseFloat(inset[1]) : 0);
    const tabs = Array.from(scroller.querySelectorAll<HTMLElement>("[role=tab]")).map((t) => {
      const r = t.getBoundingClientRect();
      return { left: r.left, right: r.right };
    });
    // A tab is on screen when any of it shows; it is whole when all of it does.
    const shown = tabs.filter((r) => r.right > left + 1 && r.left < right - 1);
    const whole = shown.filter((r) => r.left >= left - 1 && r.right <= right + 1);
    const style = getComputedStyle(scroller);
    return {
      total: tabs.length,
      shown: shown.length,
      whole: whole.length,
      more: document.querySelector("[data-testid=tab-bar-more] .tab-bar__more-count")?.textContent,
      // A drawn scrollbar takes height from the box (classic) or is styled
      // visible (overlay); neither may show (#6694).
      barHeight: scroller.offsetHeight - scroller.clientHeight,
      scrollbarWidth: style.scrollbarWidth,
    };
  });
}

test("an 800px strip draws no scrollbar and counts only the hidden tabs (#6694)", async ({
  page,
}) => {
  mkdirSync(DIR, { recursive: true });
  await boot(page, { terminal: true });
  // The product run's shape (a connection, its second session, another one),
  // plus two more so the strip overflows at 800px here too.
  const ids = await addTabs(page, [
    "sys-pr-tab-label-2f3a243a",
    "sys-pr-tab-label-2f3a243a",
    "sys-pr-tab-label-a4ed0cbd",
    "Production database replica eu-central 1",
    "Production database replica eu-central 2",
  ]);
  await page.evaluate(
    ([tabId]) => {
      const tab = document.querySelector(`[data-testid="tab-${tabId}"]`)!;
      const panel = tab.closest<HTMLElement>("[data-testid^=panel-content-]")!;
      const panelId = panel.dataset.testid!.slice("panel-content-".length);
      window.__visual.store.getState().setActiveTab(tabId, panelId);
    },
    [ids[1]]
  );
  // Sub-pixel strip widths around 800px: the count must not drift off.
  for (const width of [800, 760, 780, 790, 797, 799, 801, 803, 811, 820, 840, 870, 880]) {
    await page.setViewportSize({ width, height: 600 });
    const v = await stripView(page);
    if (width === 800) {
      await page.screenshot({ path: join(DIR, "tab-strip--800x600--no-scrollbar.png") });
      expect(v.whole, "the strip overflows at 800x600").toBeLessThan(v.total);
    }
    expect(v.barHeight, `${width}px: the strip draws a scrollbar`).toBe(0);
    expect(v.scrollbarWidth, `${width}px: the strip's native scrollbar is hidden`).toBe("none");
    expect(v.shown, `${width}px: a tab shows cut in half`).toBe(v.whole);
    if (v.whole < v.total) {
      expect(Number(v.more), `${width}px: "N more" counts the tabs not shown`).toBe(
        v.total - v.whole
      );
    } else {
      expect(v.more, `${width}px: nothing is hidden`).toBeUndefined();
    }
  }
});
