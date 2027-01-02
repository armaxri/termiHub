/**
 * #6403: with ten tabs titled "Production database replica eu-central N" at
 * 800x600 every tab read `entral 4` — the head of the middle-truncated title
 * shrank to nothing and only a partial tail was left, so no tab could be told
 * apart. The head has priority: each visible tab shows at least the first word
 * of its title, a tail that does not fit is shortened to fewer whole words or
 * dropped (before the head is), and no visible tail starts mid-word.
 *
 * #6410: a start every tab shares ("Prod…" on every tab) tells none apart, so
 * it is dropped: `…central 8`. The start stays where it distinguishes.
 *
 * #6736: a duplicate counter ("(2)") has a slot of its own, outside the room
 * the name is cut to fit, so twin tabs show the same head of their name.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { middleEllipsisProblems } from "./middleEllipsisAudit";
import { SCREENS } from "./surfaces";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    /** What the harness exposes (see harness/boot.ts). */
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "tab-title-head");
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

/**
 * What each tab visible in the strip shows of its title: the head's text
 * actually on screen (clipped by its box), and the tail's.
 */
async function visibleTitles(page: Page, ids: string[]) {
  await page.waitForTimeout(400);
  await settle(page);
  return page.evaluate((all) => {
    const scroller = document.querySelector<HTMLElement>("[data-testid=tab-bar-scroller]")!;
    // The strip's visible window: the scroller less what its clip-path hides.
    const box = scroller.getBoundingClientRect();
    const inset = /inset\(\s*\S+\s+([\d.]+)px\s+\S+\s+([\d.]+)px/u.exec(scroller.style.clipPath);
    const view = {
      left: box.left + (inset ? parseFloat(inset[2]) : 0),
      right: box.right - (inset ? parseFloat(inset[1]) : 0),
    };
    /** The characters of `el`'s text whose glyph lies wholly inside `clip`. */
    const shown = (el: HTMLElement | null, clip: DOMRect): string => {
      const node = el?.firstChild;
      if (!node || node.nodeType !== Node.TEXT_NODE) return "";
      const text = node.textContent ?? "";
      const range = document.createRange();
      let out = "";
      for (let i = 0; i < text.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const r = range.getBoundingClientRect();
        out += r.left >= clip.left - 0.5 && r.right <= clip.right + 0.5 ? text[i] : "\u0000";
      }
      return out;
    };
    return all
      .map((id) => {
        const tab = document.querySelector<HTMLElement>(`[data-testid="tab-${id}"]`)!;
        const r = tab.getBoundingClientRect();
        const visible = r.left >= view.left - 1 && r.right <= view.right + 1;
        const hidden = r.right <= view.left + 1 || r.left >= view.right - 1;
        const title = tab.querySelector<HTMLElement>(".tab__title")!.getBoundingClientRect();
        const outer = tab.querySelector<HTMLElement>(".tab__title-head");
        // A start every tab shares is dropped (#6410): the head shows a bare
        // "…" and keeps the start for assistive tech only.
        const hiddenHead = outer?.querySelector<HTMLElement>(".sr-only") ?? null;
        const head = hiddenHead ? outer!.querySelector<HTMLElement>("[aria-hidden=true]") : outer;
        const tail = tab.querySelector<HTMLElement>(".tab__title-tail");
        const headBox = head?.getBoundingClientRect();
        const headClip = headBox
          ? new DOMRect(
              Math.max(headBox.left, title.left),
              0,
              Math.min(headBox.right, title.right) - Math.max(headBox.left, title.left),
              0
            )
          : title;
        return {
          id,
          visible,
          cut: !visible && !hidden,
          active: tab.getAttribute("aria-selected") === "true",
          full: (tab.getAttribute("data-tooltip") ?? "").split("\n")[0],
          elided: hiddenHead !== null,
          head: (hiddenHead ?? head)?.textContent ?? "",
          tail: tail?.textContent ?? "",
          headShown: shown(head, headClip),
          tailShown: shown(tail, title),
        };
      })
      .filter((t) => t.visible || t.cut);
  }, ids);
}

/**
 * The shortest end of `title` (from a word start or after a hyphen) that no
 * other title ends in: what must stay readable on its tab (#6403 review).
 */
function distinguishingEnd(title: string, titles: string[]): string {
  const others = titles.filter((t) => t !== title);
  for (let i = title.length - 1; i > 0; i--) {
    if (!/[\s-]/u.test(title[i - 1]) || /\s/u.test(title[i])) continue;
    const end = title.slice(i);
    if (!others.some((o) => o === end || o.endsWith(` ${end}`) || o.endsWith(`-${end}`)))
      return end;
  }
  return title;
}

/** Every listed tab (or only the active one) shows its distinguishing end whole. */
function expectDistinguishingEnds(
  tabs: Awaited<ReturnType<typeof visibleTitles>>,
  titles: string[],
  when: string
): void {
  for (const t of tabs) {
    const end = distinguishingEnd(t.full, titles);
    expect(t.tailShown, `${when}: "${t.full}"'s tail is clipped`).toBe(t.tail);
    expect(
      t.tailShown.endsWith(end) && t.tailShown.length >= end.length,
      `${when}: "${t.full}" shows "…${t.tailShown}", not its end "${end}"`
    ).toBe(true);
  }
}

/** No tab is cut in half by either edge of the strip (#6403 review). */
function expectWholeTabs(tabs: Awaited<ReturnType<typeof visibleTitles>>, when: string): void {
  expect(
    tabs.filter((t) => t.cut).map((t) => t.full),
    `${when}: a tab is half visible`
  ).toEqual([]);
}

test("ten long prose tabs sharing their start at 800x600 show … and their ends", async ({
  page,
}) => {
  mkdirSync(DIR, { recursive: true });
  await boot(page, { terminal: true });
  const ids = await addTabs(page, TITLES);
  const tabs = await visibleTitles(page, ids);
  await page.screenshot({ path: join(DIR, "ten-tabs--800x600.png") });
  expectWholeTabs(tabs, "at the end");
  // 422px of strip beside "N more" and a 120px tab minimum: at most three
  // fit; the floor keeps that many (#6403 review).
  expect(tabs.length, "three whole tabs are visible").toBeGreaterThanOrEqual(3);
  for (const t of tabs) {
    // Every tab starts "Production database replica eu-central": that start
    // tells none apart, so it is dropped for the end that does (#6410).
    expect(t.elided, `"${t.full}" shows "${t.headShown}|${t.tailShown}"`).toBe(true);
    expect(t.headShown, `"${t.full}" shows "${t.headShown}|${t.tailShown}"`).toBe("\u2026");
    // The room the start leaves goes to the end: `…central 8`, not just `…8`
    // (the active tab gives some of it to its close button).
    if (!t.active) {
      expect(t.tailShown, `"${t.full}" shows only "…${t.tailShown}"`).toMatch(/^\S*central \d+$/u);
    }
    // The tail, when there is one, is shown whole: it never starts mid-word.
    if (t.tail) {
      expect(t.tailShown, `"${t.full}" tail is clipped`).toBe(t.tail);
      expect(`${t.head}${t.tail}`).toBe(t.full);
      expect(/[\s-]$/u.test(t.head), `"${t.full}" tail starts mid-word`).toBe(true);
    }
  }
  expect(await page.evaluate(middleEllipsisProblems)).toEqual([]);
  // The full title is the tab's tooltip.
  for (const t of tabs) expect(TITLES).toContain(t.full);
  expectDistinguishingEnds(tabs, TITLES, "at the end");

  // A wheel notch, a free scroll to an odd offset: the strip settles on whole tabs.
  const bar = (await page.locator("[data-testid=tab-bar]").boundingBox())!;
  await page.mouse.move(bar.x + bar.width / 3, bar.y + bar.height / 2);
  await page.mouse.wheel(0, -100);
  const wheeled = await visibleTitles(page, ids);
  expectWholeTabs(wheeled, "after a wheel notch");
  // The hovered tab's close button takes room: its end still shows beside it.
  expectDistinguishingEnds(wheeled, TITLES, "after a wheel notch (one tab hovered)");
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>("[data-testid=tab-bar-scroller]")!;
    scroller.scrollLeft = 77;
  });
  const scrolled = await visibleTitles(page, ids);
  expectWholeTabs(scrolled, "after a free scroll");
  expectDistinguishingEnds(scrolled, TITLES, "after a free scroll");
  // Activate a tab in view: the active tab (with its close button) keeps its end.
  const inView = scrolled[0].id;
  await page.evaluate((id) => {
    const tab = document.querySelector(`[data-testid="tab-${id}"]`)!;
    const panel = tab.closest<HTMLElement>("[data-testid^=panel-content-]")!;
    window.__visual.store
      .getState()
      .setActiveTab(id, panel.dataset.testid!.slice("panel-content-".length));
  }, inView);
  const activated = await visibleTitles(page, ids);
  expect(activated.find((t) => t.id === inView)?.active).toBe(true);
  expectWholeTabs(activated, "after activating a tab in view");
  expectDistinguishingEnds(activated, TITLES, "after activating a tab in view");
  await page.screenshot({ path: join(DIR, "ten-tabs--800x600--scrolled.png") });
});

test("tabs that share the last word keep enough of their end to tell them apart", async ({
  page,
}) => {
  await boot(page, { terminal: true });
  const titles = [1, 2, 3].flatMap((n) => [
    `Production database replica eu-central ${n}`,
    `Production database replica us-east ${n}`,
  ]);
  const ids = await addTabs(page, titles);
  const tabs = await visibleTitles(page, ids);
  await page.screenshot({ path: join(DIR, "shared-numbers--800x600.png") });
  expectWholeTabs(tabs, "shared numbers");
  // Three whole tabs fit, each with the end that tells it apart
  // (`…central 3` beside `…east 3`), the active one included.
  expect(tabs.length, "three whole tabs are visible").toBeGreaterThanOrEqual(3);
  expect(tabs.some((t) => t.active)).toBe(true);
  expectDistinguishingEnds(tabs, titles, "shared numbers");
});

const MIXED_TITLES = [1, 2, 3, 4, 5].flatMap((n) => [
  `Production database replica eu-central ${n}`,
  `Staging database replica us-east ${n}`,
]);

/**
 * The whole tabs of a strip of tabs whose starts differ, at `width`x600. Each
 * keeps at least four letters of its start (#6443): "Prod…" beside "Stag…",
 * never "P…" beside "Sta…" nor a bare "…" — production vs staging is what
 * tells these tabs apart — and what each tab shows tells it apart.
 */
async function mixedStrip(page: Page, width: number, spacing = 0) {
  await page.setViewportSize({ width, height: 600 });
  await boot(page, { terminal: true });
  // Wider text, as Linux CI's font rendering draws it (#6441): no fit may
  // rest on a pixel or two of room.
  if (spacing) await page.addStyleTag({ content: `.tab__title{letter-spacing:${spacing}px}` });
  const ids = await addTabs(page, MIXED_TITLES);
  const tabs = await visibleTitles(page, ids);
  const suffix = spacing ? "--wide" : "";
  await page.screenshot({ path: join(DIR, `mixed-starts--${width}x600${suffix}.png`) });
  expectWholeTabs(tabs, `mixed starts at ${width}px`);
  expect(tabs.length, "three whole tabs are visible").toBeGreaterThanOrEqual(3);
  const shown = tabs.map(
    (t) => `${t.headShown.split(String.fromCharCode(0)).join("")}|${t.tailShown}`
  );
  for (const [i, t] of tabs.entries()) {
    expect(t.elided, `"${t.full}" dropped its distinguishing start`).toBe(false);
    expect(t.headShown.startsWith(t.full.slice(0, 4)), `"${t.full}" shows "${shown[i]}"`).toBe(
      true
    );
    // The tail, when there is one, is shown whole.
    expect(t.tailShown, `"${t.full}" tail is clipped`).toBe(t.tail);
  }
  expect(new Set(shown).size, shown.join(" / ")).toBe(shown.length);
  return tabs;
}

test("tabs whose starts differ keep a meaningful start (#6410, #6443)", async ({ page }) => {
  await mixedStrip(page, 800);
});

test("a narrower strip of tabs whose starts differ keeps three tabs and their starts (#6443)", async ({
  page,
}) => {
  // Narrower than 800px, as wider fonts (Linux CI) make an 800px strip: the
  // end gives way before the start does (`Prod…5`, not `P…central 5`).
  await mixedStrip(page, 780);
});

test("a strip too narrow for the ends still keeps three tabs apart by their starts (#6410)", async ({
  page,
}) => {
  await mixedStrip(page, 760);
});

for (const width of [800, 780, 760]) {
  test(`tabs whose starts differ keep their start in a wider font at ${width}px (#6441)`, async ({
    page,
  }) => {
    // 0.3px a letter is wider than CI's fonts draw these titles.
    await mixedStrip(page, width, 0.3);
  });
}

test("a duplicate's counter does not eat into its cut name at 800x600 (#6736)", async ({
  page,
}) => {
  mkdirSync(DIR, { recursive: true });
  await boot(page, { terminal: true });
  // The product run's shape: a connection, its second session, another one,
  // plus two more so the strip is full and every tab is cut.
  // Each tab opens a saved connection: two sessions of one get "(2)".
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
              { contentType: "terminal", connectionId: `conn-${title}` }
            ) as string
      ),
    [
      "sys-pr-tab-label-2f3a243a",
      "sys-pr-tab-label-2f3a243a",
      "sys-pr-tab-label-a4ed0cbd",
      "Production database replica eu-central 1",
      "Production database replica eu-central 2",
    ]
  );
  // The last tab is active, so none of the three carries a close button;
  // the strip is scrolled back to its start to show them.
  await parkPointer(page);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("[data-testid=tab-bar-scroller]")!.scrollLeft = 0;
  });
  await page.waitForTimeout(400);
  await settle(page);
  const tabs = await page.evaluate(
    (all) =>
      all.map((id) => {
        const tab = document.querySelector<HTMLElement>(`[data-testid="tab-${id}"]`)!;
        const head = tab.querySelector<HTMLElement>(".tab__title-head")!;
        const tail = tab.querySelector<HTMLElement>(".tab__title-tail");
        const counter = tab.querySelector<HTMLElement>(".tab__title-counter");
        const title = tab.querySelector<HTMLElement>(".tab__title")!.getBoundingClientRect();
        const box = tab.getBoundingClientRect();
        const c = counter?.getBoundingClientRect();
        return {
          head: head.textContent ?? "",
          headWidth: head.getBoundingClientRect().width,
          headCut: head.scrollWidth > head.clientWidth,
          tail: tail?.textContent ?? "",
          counter: counter?.textContent ?? "",
          counterWidth: c?.width ?? 0,
          // The counter is drawn whole, inside its title and its tab.
          counterWhole: c
            ? c.left >= title.left - 0.5 &&
              c.right <= title.right + 0.5 &&
              c.right <= box.right + 0.5 &&
              counter!.scrollWidth <= counter!.clientWidth
            : true,
          width: box.width,
        };
      }),
    ids.slice(0, 3)
  );
  await page.screenshot({ path: join(DIR, "duplicate-counter--800x600.png") });
  const [first, twin, other] = tabs;
  const shown = tabs.map((t) => `${t.head}|${t.tail}${t.counter} (${t.headWidth}px)`).join(" / ");
  // The strip is full: the names are cut, so the test is about the cut.
  expect(first.headCut, shown).toBe(true);
  expect(twin.counter).toBe(" (2)");
  expect(twin.counterWhole, shown).toBe(true);
  // Twin tabs show the same head of their name, cut at the same point.
  expect(twin.head, shown).toBe(first.head);
  expect(twin.tail, shown).toBe(first.tail);
  expect(Math.abs(twin.headWidth - first.headWidth), shown).toBeLessThanOrEqual(1);
  // The third tab's name is cut the same way too.
  expect(other.head, shown).toBe(first.head);
  // The duplicate is wider by its counter's slot rather than cut shorter.
  expect(twin.width - first.width, shown).toBeGreaterThanOrEqual(twin.counterWidth - 1);
});
