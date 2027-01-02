/**
 * #10289: small click targets reach the WCAG 2.2 AA 2.5.8 minimum of 24x24 px
 * while their glyphs keep their size. The tab close X (20 px), the tab-group
 * chip close X (14 px), the New tab group control (22 px) and the Settings nav
 * "Advanced" toggle (20 px tall) grow their hit area with the shared
 * `ui-hit-target` utility (global.css), not a bigger icon.
 *
 * The two close glyphs are pointer-only and hidden from assistive tech, so the
 * axe scan (a11yScan.spec.ts) cannot measure them. This spec measures what a
 * pointer actually hits: from the target's centre it walks outwards along the
 * row and the column with `document.elementFromPoint` and records how far the
 * target (or something inside it) is still the element hit. That is the
 * clickable box, clipped by whatever covers or clips it. Checked at the
 * default window (1280x800) and the minimum one (800x600); the Advanced
 * toggle at 1280x800, where the grouped nav shows.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts targetSize --workers=1`.
 */

import { expect, test, type Page } from "./visualTest";

import { boot, id, settle, showSidebar } from "./captureKit";

/** WCAG 2.2 AA 2.5.8 Target Size (Minimum). */
const MIN = 24;

/** How far past the minimum the walk looks, in CSS px, on each side. */
const REACH = 40;

const WINDOWS = [
  { width: 1280, height: 800 },
  { width: 800, height: 600 },
] as const;

/** The clickable box of one target, as far as a pointer reaches it. */
interface HitBox {
  width: number;
  height: number;
  /** The glyph's drawn size, which must not change. */
  iconWidth: number;
  iconHeight: number;
}

/**
 * Measure the clickable box of the element `selector` names: the run of
 * points through its centre, along the row and along the column, where
 * `elementFromPoint` hits the element or one of its descendants.
 */
async function hitBox(page: Page, selector: string): Promise<HitBox> {
  await page.locator(selector).first().waitFor();
  return page.evaluate(
    ([sel, reach]) => {
      const el = document.querySelector(sel)!;
      const rect = el.getBoundingClientRect();
      const cx = Math.round(rect.left + rect.width / 2);
      const cy = Math.round(rect.top + rect.height / 2);
      const hits = (x: number, y: number) => {
        const at = document.elementFromPoint(x, y);
        return at !== null && el.contains(at);
      };
      const run = (dx: number, dy: number) => {
        let n = 0;
        while (n < reach && hits(cx + dx * (n + 1), cy + dy * (n + 1))) n++;
        return n;
      };
      if (!hits(cx, cy)) throw new Error(`${sel}: its centre is covered by another element`);
      const icon = el.querySelector("svg")?.getBoundingClientRect();
      return {
        width: run(-1, 0) + 1 + run(1, 0),
        height: run(0, -1) + 1 + run(0, 1),
        iconWidth: icon ? Math.round(icon.width) : 0,
        iconHeight: icon ? Math.round(icon.height) : 0,
      };
    },
    [selector, REACH] as const
  );
}

function expectTarget(box: HitBox, what: string, icon?: number): void {
  expect.soft(box.width, `${what}: clickable width`).toBeGreaterThanOrEqual(MIN);
  expect.soft(box.height, `${what}: clickable height`).toBeGreaterThanOrEqual(MIN);
  if (icon !== undefined) {
    expect.soft([box.iconWidth, box.iconHeight], `${what}: icon size`).toEqual([icon, icon]);
  }
}

/** Two tab groups, each with two tabs; returns the active tab's id. */
async function twoGroups(page: Page): Promise<string> {
  return (await page.evaluate(() => {
    const s = () => window.__visual.store.getState();
    const local = { type: "local", config: {} };
    const add = (title: string) =>
      s().addTab(title, "local", local, { contentType: "terminal" }) as string;
    add("api");
    add("build");
    s().addTabGroup("Lab");
    add("notes");
    return add("logs");
  })) as string;
}

for (const size of WINDOWS) {
  test.describe(`target size at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size, timezoneId: "UTC", locale: "en-US" });

    for (const theme of ["dark", "light"] as const) {
      test(`tab strip close glyphs and New tab group, ${theme}`, async ({ page }) => {
        await boot(page, { terminal: true }, theme);
        const active = await twoGroups(page);
        await page.locator(id(`tab-${active}`)).waitFor();
        await settle(page);

        expectTarget(await hitBox(page, id(`tab-close-${active}`)), "tab close X", 14);
        expectTarget(
          await hitBox(page, `.tab-group-chip--active ${id("tab-group-chip-close")}`),
          "tab-group chip close X",
          12
        );
        expectTarget(await hitBox(page, id("tab-group-add")), "New tab group", 14);
      });

      test(`New tab group with one group (labelled), ${theme}`, async ({ page }) => {
        await boot(page, { terminal: true }, theme);
        await settle(page);
        expectTarget(await hitBox(page, id("tab-group-add")), "New tab group (labelled)", 14);
      });
    }
  });
}

/* The grouped Settings nav, with its Advanced toggle, shows at the default
   window; at 800x600 the nav is the compact strip, which has no toggle. */
test.describe("target size of the Settings nav at 1280x800", () => {
  test.use({ viewport: WINDOWS[0], timezoneId: "UTC", locale: "en-US" });

  for (const theme of ["dark", "light"] as const) {
    test(`Settings nav Advanced toggle, ${theme}`, async ({ page }) => {
      await boot(page, { populated: true }, theme);
      await showSidebar(page, "connections");
      await page.evaluate(() => {
        const state = window.__visual.store.getState() as unknown as {
          openSettingsTab(target: { category: string }): void;
        };
        state.openSettingsTab({ category: "general" });
      });
      const toggle = id("settings-navgroup-advanced-toggle");
      await page.locator(toggle).waitFor();
      await settle(page);
      expectTarget(await hitBox(page, toggle), "Settings Advanced toggle (folded)");
      await page.locator(toggle).click();
      await expect(page.locator(toggle)).toHaveAttribute("aria-expanded", "true");
      await settle(page);
      expectTarget(await hitBox(page, toggle), "Settings Advanced toggle (open)");
    });
  }
});
