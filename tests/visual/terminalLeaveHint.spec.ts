/**
 * The way out of a focused terminal (#8497), in the rendered app at 800x600 in
 * dark and light: the first time a terminal takes focus from the keyboard, a
 * chip in its top-right corner names the key that leaves it, and the input is
 * described with the leave keys. The chip goes away when the terminal loses
 * focus and does not come back in the session.
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const CHIP = '[data-testid="terminal-leave-hint"]';

/** Boot the app in `theme` with one shown terminal tab; return its id. */
async function bootTerminal(page: Page, theme: string): Promise<string> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { terminal: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  const tabId = await page.evaluate(
    () =>
      window.__visual.store
        .getState()
        .addTab(
          "Visual",
          "local",
          { type: "local", config: {} },
          { contentType: "terminal" }
        ) as string
  );
  await page.waitForFunction(() => window.__VISUAL_INVOKED__?.includes("create_connection"));
  return tabId;
}

/** Move focus off the terminal, then back onto it as a keyboard user would. */
async function focusFromKeyboard(page: Page, input: string): Promise<void> {
  await page.evaluate((sel) => {
    (document.querySelector(sel) as HTMLElement | null)?.blur();
  }, input);
  // A non-modifier key press makes the input modality "keyboard".
  await page.keyboard.press("Escape");
  await page.evaluate((sel) => {
    (document.querySelector(sel) as HTMLElement | null)?.focus();
  }, input);
}

test.describe("terminal leave hint", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  for (const theme of ["dark", "light"]) {
    test(`the first keyboard focus names the leave key (${theme})`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      // Hold the clock: the chip leaves on its own after a few seconds.
      await page.clock.install();
      const tabId = await bootTerminal(page, theme);
      const input = `[data-testid="terminal-input-${tabId}"]`;
      await page.locator(input).waitFor({ state: "attached" });

      // A pointer focus shows nothing.
      await page.mouse.click(400, 300);
      await expect(page.locator(CHIP)).toHaveCount(0);

      await focusFromKeyboard(page, input);
      const chip = page.locator(CHIP);
      await expect(chip).toBeVisible();
      await expect(chip).toHaveText(/^(Cmd|Ctrl)\+F6 leaves the terminal$/);

      // The input is described with the leave keys on every focus.
      const description = await page.evaluate((sel) => {
        const id = document.querySelector(sel)?.getAttribute("aria-describedby");
        return id ? (document.getElementById(id)?.textContent ?? null) : null;
      }, input);
      expect(description).toMatch(/^Press (Cmd|Ctrl)\+F6 to move to the next area/);

      const path = join(SCREENS, "terminal-leave-hint", `first-focus--800x600--${theme}.png`);
      await page.screenshot({ path });
      await test
        .info()
        .attach(`first focus (800x600, ${theme})`, { path, contentType: "image/png" });

      // Leaving the terminal takes the chip down, and it does not come back.
      await page.evaluate((sel) => {
        (document.querySelector(sel) as HTMLElement | null)?.blur();
      }, input);
      await expect(chip).toHaveCount(0);
      await focusFromKeyboard(page, input);
      await expect(chip).toHaveCount(0);
    });
  }
});
