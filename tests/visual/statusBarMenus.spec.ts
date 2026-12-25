/**
 * #8716: the status-bar chips that act on a click open a menu first, built
 * with the one `StatusBarMenu`. Highlighting ticks On or Off and Interface size
 * ticks the current size and offers Reset. Each menu is opened at 800x600 and
 * 1280x800, dark and light: it shows, ticks the current value, and the click
 * changed nothing. Screenshots go to screens/status-bar-menus/ for review.
 * The Broadcast menu is covered by vitest (BroadcastStatus.test.tsx): the
 * visual harness's mock backend serves no broadcast region, so a broadcast
 * never starts here.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "status-bar-menus");
const THEMES = ["dark", "light"] as const;
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
] as const;

/**
 * Each chip, its menu, the row the menu must show ticked, and the interface
 * size it is opened at (Interface size shows only while zoomed).
 */
const MENUS = [
  {
    chip: "status-bar-highlighting",
    menu: "status-bar-highlighting-menu",
    ticked: "On",
    zoom: 1,
  },
  { chip: "interface-size-status", menu: "interface-size-menu", ticked: "125 %", zoom: 1.25 },
] as const;

const id = (testId: string) => `[data-testid="${testId}"]`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/**
 * Boot with a local terminal and highlighting on for its session.
 */
async function boot(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(() => {
    const store = window.__visual.store;
    store
      .getState()
      .addTab(
        "build-1",
        "local",
        { type: "local", config: {} },
        { contentType: "terminal", sessionId: "visual-highlighting" }
      );
    store.setState({ sessionHighlighting: { "visual-highlighting": true } });
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(`status-bar menus at ${size}`, () => {
    test.use({ viewport });

    test("each acting chip opens a menu and changes nothing, dark and light", async ({
      page,
    }, testInfo) => {
      mkdirSync(DIR, { recursive: true });
      await boot(page);
      for (const theme of THEMES) {
        await page.evaluate((t) => window.__visual.applyTheme(t), theme);
        await settle(page);
        for (const { chip, menu, ticked, zoom } of MENUS) {
          await page.evaluate((z) => window.__visual.store.setState({ zoomLevel: z }), zoom);
          await settle(page);
          let trigger = page.locator(`${id("status-bar")} ${id(chip)}`);
          // A narrow bar moves the chip into "+N" (#6390): open it from there.
          if (!(await trigger.isVisible())) {
            await page.locator(id("status-bar-overflow")).click();
            trigger = page.locator(`${id("status-bar-overflow-panel")} ${id(chip)}`);
          }
          await expect(trigger, `${theme}: ${chip} shows`).toBeVisible();
          await trigger.click();
          const surface = page.locator(id(menu));
          await expect(surface, `${theme}: ${chip} opens its menu`).toBeVisible();
          // Under interface zoom every menu opens off its trigger (#8722); the
          // interface-size menu only exists while zoomed, so it skips this check.
          const box = chip === "interface-size-status" ? null : (await surface.boundingBox())!;
          const window = page.viewportSize()!;
          expect
            .soft(
              !box ||
                (box.x >= 0 &&
                  box.y >= 0 &&
                  box.x + box.width <= window.width + 0.5 &&
                  box.y + box.height <= window.height + 0.5),
              `${theme}: ${chip} menu inside the window`
            )
            .toBe(true);
          if (ticked) {
            await expect
              .soft(surface.locator('[role="menuitemradio"][aria-checked="true"]'))
              .toHaveText(ticked);
          }
          const file = join(DIR, `${chip}--${size}-${theme}.png`);
          await page.screenshot({ path: file, animations: "disabled" });
          await testInfo.attach(`${chip} ${size} (${theme})`, {
            path: file,
            contentType: "image/png",
          });
          await page.keyboard.press("Escape");
          await expect(surface).toHaveCount(0);
          // The click changed nothing: highlighting still on, still 125 %.
          if (zoom === 1) {
            await expect(trigger).toContainText("Highlighting: On");
          } else {
            await expect(trigger).toContainText("125 %");
          }
          // Close a "+N" popover the chip was opened from.
          await page.keyboard.press("Escape");
        }
      }
    });
  });
}
