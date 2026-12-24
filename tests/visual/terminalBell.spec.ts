/**
 * The visual bell of the shown terminal (#8495), in the rendered app at
 * 800x600 in dark and light: a BEL in the terminal you are looking at puts
 * the flash class on it, whose edge is drawn in the bell mark's accent. The
 * capture runs under reduced motion, where the flash is a still one-second
 * outline, so the screenshot shows the flash state rather than a frame of its
 * fade. With motion the class is set the same way and the edge fades out.
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { VISUAL_SESSION_ID } from "./harness/interactionIds";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const FLASH_CLASS = "terminal-bell-flash";

/** Emit `data` as terminal output of the visual session. */
async function emit(page: Page, data: string): Promise<void> {
  await page.evaluate(
    ([session, bytes]) =>
      window.__visual.emit("terminal-output", { session_id: session, data: btoa(bytes) }),
    [VISUAL_SESSION_ID, data] as const
  );
}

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

/**
 * Ring the bell until the terminal flashes: the output listener attaches just
 * after `create_connection` resolves, so the first emit can land before it.
 */
async function ringUntilFlash(page: Page, renderer: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const flashing = () =>
          page.evaluate(
            ([sel, cls]) => document.querySelector(sel)?.classList.contains(cls) ?? false,
            [renderer, FLASH_CLASS] as const
          );
        if (await flashing()) return true;
        await emit(page, "$ make\r\n\x07");
        await page.waitForTimeout(100);
        return flashing();
      },
      { message: "the shown terminal to flash its bell", timeout: 15_000 }
    )
    .toBe(true);
}

test.describe("terminal bell", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  for (const theme of ["dark", "light"]) {
    test(`a bell flashes the shown terminal (${theme})`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      // A controllable clock: the capture holds the one-second flash, which
      // a screenshot taken on a loaded machine could otherwise miss.
      await page.clock.install();
      const tabId = await bootTerminal(page, theme);
      const renderer = `[data-testid="terminal-renderer-${tabId}"]`;
      await ringUntilFlash(page, renderer);

      // Stop the clock, let that flash and its rate limit pass, and ring once
      // more: time now only moves in small steps, so the flash holds for the
      // capture.
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
      await page.clock.runFor(1_500);
      await expect(page.locator(renderer)).not.toHaveClass(new RegExp(FLASH_CLASS));
      await emit(page, "$ make\r\n\x07");
      await expect
        .poll(
          async () => {
            await page.clock.runFor(20);
            return page.evaluate(
              ([sel, cls]) => document.querySelector(sel)?.classList.contains(cls) ?? false,
              [renderer, FLASH_CLASS] as const
            );
          },
          { message: "the held bell to flash", timeout: 10_000 }
        )
        .toBe(true);

      // The edge is drawn: an inset ring in a visible colour.
      const ring = await page.evaluate(
        (sel) => getComputedStyle(document.querySelector(sel)!, "::after").boxShadow,
        renderer
      );
      expect(ring).toContain("inset");
      expect(ring).not.toContain("rgba(0, 0, 0, 0)");

      const path = join(SCREENS, "terminal-bell", `flash--800x600--${theme}.png`);
      await page.screenshot({ path });
      await test.info().attach(`flash (800x600, ${theme})`, { path, contentType: "image/png" });

      // The flash ends on its own.
      await page.clock.resume();
      await expect(page.locator(renderer)).not.toHaveClass(new RegExp(FLASH_CLASS), {
        timeout: 5_000,
      });
    });
  }
});
