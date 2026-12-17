/**
 * #7931: a tab dragged over another panel, so a reviewer can grade the drop
 * zones (`PanelDropZone`) from screenshots: over the panel's right edge the
 * preview shows the split the drop makes, over its centre it shows the tab
 * joining that panel. The pointer stays pressed while the shot is taken.
 *
 * At the default and the minimum window, in dark and light, audited for layout.
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts splitDropZones.spec --workers=1`.
 * The shots land in `test-results/screens/split-drop-zones/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import { boot, CAPTURE_THEMES, CAPTURE_WINDOWS, CaptureSet, id } from "./captureKit";

const STATES = {
  edge: "I drag a tab over the right edge of the other panel: can I see it will split that panel and where the tab lands?",
  center:
    "I drag a tab over the middle of the other panel: can I see it will join that panel's tabs?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("split-drop-zones", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

const LOCAL = { type: "local", config: {} };

const TERMINAL_INPUT = {
  kind: "clipped-control" as const,
  match: /terminal-input-tab-/,
  why: "the terminal's keyboard input is a 0px off-screen textarea by design",
};

/**
 * Boot with a left panel ("api", "build") and a right panel ("logs").
 * Returns the dragged tab ("build").
 */
async function bootSplit(page: Page, theme: string): Promise<string> {
  await boot(page, { populated: true, terminal: true }, theme);
  const tab = await page.evaluate((local) => {
    const store = window.__visual.store;
    store.getState().addTab("api", "local", local, { contentType: "terminal" });
    const tab = store.getState().addTab("build", "local", local, {
      contentType: "terminal",
    }) as string;
    // The split's new panel is the active one, so "logs" opens there.
    store.getState().splitPanel("horizontal");
    store.getState().addTab("logs", "local", local, { contentType: "terminal" });
    return tab;
  }, LOCAL);
  await page.locator(id(`tab-${tab}`)).waitFor();
  await expect(page.locator('[data-testid^="panel-content-"]')).toHaveCount(2);
  return tab;
}

/** Press on the centre of `target` and move a little, so the drag starts. */
async function startDrag(page: Page, target: Locator): Promise<void> {
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2 + 6, { steps: 3 });
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`split drop zones at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      for (const state of ["edge", "center"] as const) {
        test(state, async ({ page }) => {
          const tab = await bootSplit(page, theme);
          await startDrag(page, page.locator(id(`tab-${tab}`)));
          // The right panel's zone: each panel draws its own, left panel first.
          const zone = page
            .locator(
              state === "edge"
                ? '[data-testid^="panel-drop-edge-"][data-testid$="-right"]'
                : '[data-testid^="panel-drop-center-"]'
            )
            .last();
          await zone.waitFor({ timeout: 10_000 });
          const box = (await zone.boundingBox())!;
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
          await expect(zone).toHaveAttribute("data-drop-over", "true");
          const preview = state === "edge" ? "right" : "center";
          await expect(page.locator(`.panel-drop-zone__preview--${preview}`)).toBeVisible();
          await CAPTURES.shoot(page, state, win, theme, "body", [TERMINAL_INPUT]);
          await page.mouse.up();
        });
      }
    });
  }
}
