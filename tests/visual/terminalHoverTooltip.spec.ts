/**
 * The terminal's hover tooltip (#9861), in the rendered app at 800x600 in dark
 * and light: hovering a failed command's mark and a URL in the output shows the
 * app's own themed tooltip (not the system's native title), and the keyboard
 * focus stays in the terminal while it shows.
 *
 * Screenshots land in `screens/terminal-hover-tooltip/` for human review.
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

const DIR = join(SCREENS, "terminal-hover-tooltip");
const TOOLTIP = '[data-testid="terminal-hover-tooltip"]';
const ESC = "\x1b";
const BEL = "\x07";
const osc = (body: string) => `${ESC}]133;${body}${BEL}`;
const PROMPT = "ana@build:~$ ";
const URL = "https://example.com/docs";

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Print `text` in the terminal, as its session would. */
async function print(page: Page, text: string): Promise<void> {
  await page.evaluate(
    async ([id, data]) => {
      await window.__visual.emit("terminal-output", { session_id: id, data: btoa(data) });
    },
    [VISUAL_SESSION_ID, text]
  );
  await settle(page);
}

/** The visual harness with one terminal open, in `theme`. */
async function openTerminal(page: Page, theme: string): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { terminal: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  if ((await page.locator("[data-testid^='tab-close-']").count()) === 0) {
    await page.locator("[data-testid=terminal-view-new-terminal]").click();
  }
  await page.locator(".xterm").last().waitFor();
}

/** Whether the keyboard focus is in the terminal's input. */
async function focusInTerminal(page: Page): Promise<boolean> {
  return page.evaluate(
    () => document.activeElement?.classList.contains("xterm-helper-textarea") ?? false
  );
}

// 1x: headless Chromium's WebGL terminal paints no text at other ratios (see
// terminalGlyphs.spec.ts).
test.use({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });

for (const theme of ["dark", "light"]) {
  test(`#9861: a command mark and a link explain themselves in the shared tooltip (${theme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openTerminal(page, theme);
    await print(
      page,
      `${URL}\r\n${osc("A")}${PROMPT}${osc("B")}false\r\n${osc("C")}${osc("D;1")}${osc("A")}${PROMPT}`
    );
    const screen = (await page.locator(".xterm-screen").last().boundingBox())!;
    // The terminal holds the keyboard, as while typing.
    await page.locator(".xterm-helper-textarea").last().focus();

    // The failed command's mark.
    const mark = page.locator(".terminal-command-mark--failure");
    await expect(mark).toHaveCount(1);
    expect(await mark.getAttribute("title"), "no native title").toBeNull();
    await mark.hover();
    const tooltip = page.locator(TOOLTIP);
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText("exit code 1");
    await expect(tooltip).toHaveClass(/ui-tooltip__content/);
    expect(await focusInTerminal(page), "the tooltip keeps the focus in the terminal").toBe(true);
    await page.screenshot({ path: join(DIR, `command-mark--800x600--${theme}.png`) });
    await page.mouse.move(screen.x + screen.width - 4, screen.y + screen.height - 4);
    await expect(tooltip).toHaveCount(0);

    // The URL on the first row.
    await page.mouse.move(screen.x + 30, screen.y + 4);
    await page.mouse.move(screen.x + 40, screen.y + 6);
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText(URL);
    await expect(tooltip).toContainText(/(Cmd|Ctrl)\+click to open in browser/);
    expect(await page.locator(".xterm").last().getAttribute("title")).toBeNull();
    expect(await focusInTerminal(page), "the tooltip keeps the focus in the terminal").toBe(true);
    await page.screenshot({ path: join(DIR, `link--800x600--${theme}.png`) });
  });
}
