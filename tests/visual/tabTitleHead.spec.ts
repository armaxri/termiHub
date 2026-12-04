/**
 * #6403: with ten tabs titled "Production database replica eu-central N" at
 * 800x600 every tab read `entral 4` — the head of the middle-truncated title
 * shrank to nothing and only a partial tail was left, so no tab could be told
 * apart. The head has priority: each visible tab shows at least the first word
 * of its title, a tail that does not fit is shortened to fewer whole words or
 * dropped (before the head is), and no visible tail starts mid-word.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { middleEllipsisProblems } from "./middleEllipsisAudit";
import { SCREENS } from "./surfaces";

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
    const view = scroller.getBoundingClientRect();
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
        const title = tab.querySelector<HTMLElement>(".tab__title")!.getBoundingClientRect();
        const head = tab.querySelector<HTMLElement>(".tab__title-head");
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
          full: tab.getAttribute("title") ?? "",
          head: head?.textContent ?? "",
          tail: tail?.textContent ?? "",
          headShown: shown(head, headClip),
          tailShown: shown(tail, title),
        };
      })
      .filter((t) => t.visible);
  }, ids);
}

test("ten long prose tabs at 800x600 each show the first word of their title", async ({ page }) => {
  mkdirSync(DIR, { recursive: true });
  await boot(page, { terminal: true });
  const ids = await addTabs(page, TITLES);
  const tabs = await visibleTitles(page, ids);
  await page.screenshot({ path: join(DIR, "ten-tabs--800x600.png") });
  // Wider tabs: fewer fit beside "N more", which lists the rest.
  expect(tabs.length, "several tabs are visible").toBeGreaterThanOrEqual(2);
  for (const t of tabs) {
    const firstWord = t.full.split(/\s+/u)[0];
    expect(
      t.headShown.startsWith(firstWord),
      `"${t.full}" shows "${t.headShown}|${t.tailShown}"`
    ).toBe(true);
    // The tail, when there is one, is shown whole: it never starts mid-word.
    if (t.tail) {
      expect(t.tailShown, `"${t.full}" tail is clipped`).toBe(t.tail);
      expect(`${t.head}${t.tail}`).toBe(t.full);
      expect(/\s$/u.test(t.head), `"${t.full}" tail starts mid-word`).toBe(true);
    }
  }
  expect(await page.evaluate(middleEllipsisProblems)).toEqual([]);
});
