/**
 * Horizontal choice cards in a narrow editor (#8764): the tunnel editor's
 * kinds, the file server editor's types and the jump host source, with the
 * sidebar open, at the minimum window and the usual one. A card row that has
 * too little room per card stacks its cards as full-width rows instead of
 * breaking each card's text word by word; it never wraps into a mixed layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts choiceCardsNarrow --workers=1`.
 * The shots land in `test-results/screens/choice-cards/`, named
 * `<state>--<window>.png`.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { CHOICE_HELP_CONNECTIONS } from "./harness/choiceHelpIds";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "choice-cards");
const EDITOR = '.connection-editor:not([style*="display: none"])';
const id = (testId: string) => `[data-testid="${testId}"]`;

/**
 * The narrowest a card's text column may get. A 170px card (the
 * `--radio-card-min-width` token) leaves about 122px beside its radio mark.
 */
const MIN_TEXT_WIDTH = 110;

const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];

const STATES = ["tunnel", "file-server", "jump-host"] as const;
type State = (typeof STATES)[number];

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
});

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, scenario: Record<string, unknown>): Promise<void> {
  await page.addInitScript((s) => {
    (window as unknown as { __VISUAL_SCENARIO__: unknown }).__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
}

/** Open the services sidebar and start a new service of `entry`. */
async function newService(page: Page, entry: string, editor: string): Promise<void> {
  await page.evaluate(() => {
    const store = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (store.sidebarView !== "services") store.setSidebarView("services");
  });
  await page.locator(id("services-sidebar")).waitFor();
  await page.locator(id("service-new-btn")).click();
  await page.locator(id(`service-new-${entry}`)).click();
  await page.locator(id(editor)).waitFor();
}

/** Show the card group of `state` and return it. */
async function cardsOf(page: Page, state: State): Promise<Locator> {
  switch (state) {
    case "tunnel":
      await boot(page, { populated: true });
      await newService(page, "tunnel-local", "tunnel-editor");
      await page.locator(id("tunnel-editor-change-type")).click();
      return page.locator(id("tunnel-editor-type-selector"));
    case "file-server":
      await boot(page, { populated: true });
      await newService(page, "server-http", "server-editor");
      await page.locator(id("server-editor-change-type")).click();
      return page.locator(`${id("server-editor")} .ui-radio-group--cards`);
    case "jump-host": {
      await boot(page, { populated: true, choiceHelp: true });
      await page.evaluate((cid) => {
        void window.__visual.store.getState().openConnectionEditorTab(cid);
      }, CHOICE_HELP_CONNECTIONS.hop);
      const editor = page.locator(EDITOR);
      await editor.waitFor();
      return editor
        .locator(".ui-radio-group--cards")
        .filter({ has: page.locator(id("jump-host-source-saved-0")) });
    }
  }
}

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`choice cards at ${size}`, () => {
    test.use({ viewport });

    for (const state of STATES) {
      test(`${state} cards keep their text readable`, async ({ page }) => {
        const group = await cardsOf(page, state);
        await group.scrollIntoViewIfNeeded();
        await expect(page.locator(id("sidebar"))).toBeVisible();
        await settle(page);

        const cards = await group.locator(":scope > .ui-radio-card").evaluateAll((els) =>
          els.map((el) => {
            const card = el.getBoundingClientRect();
            const label = el.querySelector(".ui-radio-card__label")!.getBoundingClientRect();
            return { top: Math.round(card.top), text: label.width };
          })
        );
        expect(cards.length, "cards in the group").toBeGreaterThanOrEqual(2);
        const width = Math.round((await group.boundingBox())!.width);

        for (const [i, card] of cards.entries()) {
          expect
            .soft(card.text, `card ${i + 1}'s text column (${state}, ${size})`)
            .toBeGreaterThanOrEqual(MIN_TEXT_WIDTH);
        }
        // One row, or one card per row: never two beside each other and one below.
        const rows = new Set(cards.map((c) => c.top)).size;
        expect
          .soft([1, cards.length], `rows of ${state} cards at ${size} (row ${width}px)`)
          .toContain(rows);
        // The usual window keeps the tunnel kinds side by side, as before.
        if (state === "tunnel" && viewport.width === 1280) {
          expect.soft(rows, `tunnel kinds at 1280x800 (row ${width}px)`).toBe(1);
        }

        const path = join(DIR, `${state}--${size}.png`);
        await page.screenshot({ path });
        await test.info().attach(`${state} (${size})`, { path, contentType: "image/png" });
      });
    }
  });
}
