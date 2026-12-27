/**
 * The visual bell of the shown terminal (#8495), in the rendered app at
 * 800x600 in dark and light: a BEL in the terminal you are looking at puts
 * the flash class on it, which washes the surface in the bell mark's colour.
 * It is a tint, never a frame (#9458), so in a split a ringing pane that is
 * not the active one does not look like it took focus: the split capture
 * shows the active frame on one pane and the bell on the other. The captures
 * run under reduced motion, where the wash holds still for one second and the
 * bell chip shows in the terminal's corner stack, so the screenshot shows the
 * flash state rather than a frame of its fade. With motion the class is set
 * the same way, the wash fades out and the chip is not drawn.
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

/** Emit `data` as terminal output of `session` (the first terminal's by default). */
async function emit(page: Page, data: string, session = VISUAL_SESSION_ID): Promise<void> {
  await page.evaluate(
    ([id, bytes]) => window.__visual.emit("terminal-output", { session_id: id, data: btoa(bytes) }),
    [session, data] as const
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

/**
 * Ring until `renderer` flashes, then stop the clock, let that flash and its
 * rate limit pass, and ring once more: time now only moves in small steps,
 * so the flash holds for the capture.
 */
async function ringAndHold(page: Page, renderer: string): Promise<void> {
  await ringUntilFlash(page, renderer);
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
}

/** The flash is a wash of the surface, never a frame (#9458). */
async function expectWashNotFrame(page: Page, renderer: string): Promise<void> {
  const after = await page.evaluate((sel) => {
    const style = getComputedStyle(document.querySelector(sel)!, "::after");
    return {
      background: style.backgroundColor,
      shadow: style.boxShadow,
      outline: style.outlineStyle,
      border: style.borderTopStyle,
    };
  }, renderer);
  expect(after.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(after.shadow).toBe("none");
  expect(after.outline).toBe("none");
  expect(after.border).toBe("none");
}

/** The pane holding tab `tabId`'s terminal shows the bell chip in its corner stack. */
async function expectBellChip(page: Page, tabId: string): Promise<void> {
  const chip = page
    .locator(".split-view__panel-content", {
      has: page.locator(`[data-testid="terminal-renderer-${tabId}"]`),
    })
    .locator("[data-testid=terminal-bell-chip]");
  await expect(chip).toBeVisible();
  await expect(chip).toHaveText("Bell");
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
      await ringAndHold(page, renderer);

      await expectWashNotFrame(page, renderer);
      await expectBellChip(page, tabId);

      const path = join(SCREENS, "terminal-bell", `flash--800x600--${theme}.png`);
      await page.screenshot({ path });
      await test.info().attach(`flash (800x600, ${theme})`, { path, contentType: "image/png" });

      // The flash and its chip end on its own.
      await page.clock.resume();
      await expect(page.locator(renderer)).not.toHaveClass(new RegExp(FLASH_CLASS), {
        timeout: 5_000,
      });
      await expect(page.locator("[data-testid=terminal-bell-chip]")).toHaveCount(0);
    });

    test(`a ringing pane that is not active keeps no active frame (${theme})`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.clock.install();
      // "api" (the first session) on the left; split, and "build" on the right
      // becomes the active pane.
      const ringing = await bootTerminal(page, theme);
      await page.evaluate(() => {
        const store = window.__visual.store;
        store.getState().splitPanel("horizontal");
        const right = (store.getState() as unknown as { activePanelId: string }).activePanelId;
        store.getState().addTab(
          "build",
          "local",
          { type: "local", config: {} },
          {
            contentType: "terminal",
            panelId: right,
          }
        );
      });
      await expect(page.locator(".split-view__panel-content--active")).toHaveCount(1);
      const renderer = `[data-testid="terminal-renderer-${ringing}"]`;
      const ringingPanel = page.locator(".split-view__panel-content", {
        has: page.locator(renderer),
      });
      await expect(ringingPanel).not.toHaveClass(/split-view__panel-content--active/);

      await ringAndHold(page, renderer);
      await expectWashNotFrame(page, renderer);
      await expectBellChip(page, ringing);
      // The bell did not move the active frame.
      await expect(ringingPanel).not.toHaveClass(/split-view__panel-content--active/);
      await expect(page.locator(".split-view__panel-content--active")).toHaveCount(1);

      const path = join(SCREENS, "terminal-bell", `split-inactive-pane--800x600--${theme}.png`);
      await page.screenshot({ path });
      await test.info().attach(`split, inactive pane rings (800x600, ${theme})`, {
        path,
        contentType: "image/png",
      });
    });
  }
});
