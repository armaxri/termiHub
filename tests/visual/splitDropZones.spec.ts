/**
 * #7931: a tab dragged over another panel, so a reviewer can grade the drop
 * zones (`PanelDropZone`) from screenshots: over the panel's right edge the
 * preview shows the split the drop makes, over its centre it shows the tab
 * joining that panel; each preview names what the drop does (#7936). At the
 * window's bottom-right corner the drag chip stays whole inside the window
 * (#7936). Dragged halfway along its own strip, the other tabs shuffle aside
 * under the drag chip (#10160). The pointer stays pressed while the shot is taken.
 *
 * At the default and the minimum window, in dark and light, audited for layout.
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts splitDropZones.spec --workers=1`.
 * The shots land in `test-results/screens/split-drop-zones/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Locator, type Page } from "./visualTest";

import { boot, CAPTURE_THEMES, CAPTURE_WINDOWS, CaptureSet, id } from "./captureKit";

const STATES = {
  edge: "I drag a tab over the right edge of the other panel: can I see it will split that panel and where the tab lands?",
  center:
    "I drag a tab over the middle of the other panel: can I see it will join that panel's tabs?",
  corner:
    "I drag a tab into the window's bottom-right corner: is the dragged tab still whole, and does the preview say the drop splits right?",
  reorder:
    "I drag the first tab halfway along its own strip: do the other tabs move aside to show where it lands, with the dragged tab under the pointer?",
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

/** The dragged tab's chip must sit wholly inside the window (#7936). */
async function expectChipInsideWindow(page: Page): Promise<void> {
  const chip = (await page.locator(".tab--drag-overlay").boundingBox())!;
  const view = page.viewportSize()!;
  expect(chip.x).toBeGreaterThanOrEqual(0);
  expect(chip.y).toBeGreaterThanOrEqual(0);
  expect(chip.x + chip.width).toBeLessThanOrEqual(view.width);
  expect(chip.y + chip.height).toBeLessThanOrEqual(view.height);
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

      for (const state of ["edge", "center", "corner"] as const) {
        test(state, async ({ page }) => {
          const tab = await bootSplit(page, theme);
          await startDrag(page, page.locator(id(`tab-${tab}`)));
          // The right panel's zone: each panel draws its own, left panel first.
          const zone = page
            .locator(
              state === "center"
                ? '[data-testid^="panel-drop-center-"]'
                : '[data-testid^="panel-drop-edge-"][data-testid$="-right"]'
            )
            .last();
          await zone.waitFor({ timeout: 10_000 });
          const box = (await zone.boundingBox())!;
          // The corner: the right zone's bottom-right, against the window edge.
          const [x, y] =
            state === "corner"
              ? [box.x + box.width - 3, box.y + box.height - 3]
              : [box.x + box.width / 2, box.y + box.height / 2];
          await page.mouse.move(x, y, { steps: 12 });
          await expect(zone).toHaveAttribute("data-drop-over", "true");
          const preview = state === "center" ? "center" : "right";
          await expect(page.locator(`.panel-drop-zone__preview--${preview}`)).toHaveText(
            state === "center" ? "Move here" : "Split right"
          );
          await expectChipInsideWindow(page);
          await CAPTURES.shoot(page, state, win, theme, "body", [TERMINAL_INPUT]);
          await page.mouse.up();
        });
      }
    });
  }
}

/** Boot with one panel holding "api", "build" and "logs"; returns their ids. */
async function bootStrip(page: Page, theme: string): Promise<string[]> {
  await boot(page, { populated: true, terminal: true }, theme);
  const ids = await page.evaluate(
    (local) =>
      ["api", "build", "logs"].map(
        (title) =>
          window.__visual.store
            .getState()
            .addTab(title, "local", local, { contentType: "terminal" }) as string
      ),
    LOCAL
  );
  await page.locator(id(`tab-${ids[2]}`)).waitFor();
  return ids;
}

const left = async (tab: Locator) => (await tab.boundingBox())!.x;

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test(`reorder within the strip at ${win.width}x${win.height}, ${theme} (#10160)`, async ({
      page,
    }) => {
      await page.setViewportSize(win);
      const [api, build, logs] = (await bootStrip(page, theme)).map((t) =>
        page.locator(id(`tab-${t}`))
      );
      const buildBefore = await left(build);
      const logsBefore = await left(logs);
      await startDrag(page, api);
      // Halfway along the strip: just past the middle of "build", in the strip's row.
      const target = (await build.boundingBox())!;
      await page.mouse.move(target.x + target.width * 0.6, target.y + target.height / 2, {
        steps: 12,
      });
      await expect(page.locator(".tab--drag-overlay")).toBeVisible();
      // "build" moves left into the gap "api" leaves; "logs" stays put.
      await expect.poll(() => left(build)).toBeLessThan(buildBefore - 10);
      expect(await left(logs)).toBeCloseTo(logsBefore, 0);
      await expect(page.locator('[data-drop-over="true"]')).toHaveCount(0);
      await expectChipInsideWindow(page);
      await CAPTURES.shoot(page, "reorder", win, theme, "body", [
        TERMINAL_INPUT,
        {
          kind: "text-overlap",
          match: /"api" — text "api" overlaps .*"api/,
          why: "the drag chip sits over the dragged tab's faded place in the strip",
        },
      ]);
      await page.mouse.up();
    });
  }
}
