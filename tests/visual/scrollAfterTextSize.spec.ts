/**
 * Scrolling right after a text size change (#8515), in the rendered app at
 * 800x600: a terminal scrolled up into its scrollback changes its text size,
 * and the first scroll after the refit moves the viewport by the asked amount
 * from where it was, for every scroll path: a mouse wheel tick,
 * `scrollLines`, `scrollToLine` and `scrollToBottom`.
 *
 * xterm 6 scrolls by a relative pixel amount from its scroll area's position,
 * so a position left in pixels of the old row height makes the first scroll
 * jump many rows. No screenshots: the checks are on the buffer rows.
 */

import { expect, test, type Page } from "@playwright/test";

import { VISUAL_SESSION_ID } from "./harness/interactionIds";
import type { VisualHandle } from "./harness/visualHandle";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

interface XtermLike {
  buffer: { active: { viewportY: number; baseY: number } };
  options: { fontSize: number };
  scrollLines(n: number): void;
  scrollToLine(line: number): void;
  scrollToBottom(): void;
}

type ScrollCall = "scrollLines" | "scrollToLine" | "scrollToBottom";

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

function rendererSel(tabId: string): string {
  return `[data-testid="terminal-renderer-${tabId}"]`;
}

/** The terminal's viewport row and bottom row, read from its xterm. */
function viewport(page: Page, tabId: string): Promise<{ viewportY: number; baseY: number }> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel) as Element & { _xtermInstance?: XtermLike };
    const buf = el._xtermInstance!.buffer.active;
    return { viewportY: buf.viewportY, baseY: buf.baseY };
  }, rendererSel(tabId));
}

/** Call one public xterm scroll method with `arg`. */
async function callScroll(page: Page, tabId: string, call: ScrollCall, arg = 0): Promise<void> {
  await page.evaluate(
    ([sel, name, n]) => {
      const el = document.querySelector(sel) as Element & { _xtermInstance?: XtermLike };
      const xterm = el._xtermInstance!;
      if (name === "scrollLines") xterm.scrollLines(n);
      else if (name === "scrollToLine") xterm.scrollToLine(n);
      else xterm.scrollToBottom();
    },
    [rendererSel(tabId), call, arg] as const
  );
  await settle(page);
}

function textSize(page: Page, tabId: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel) as Element & { _xtermInstance?: XtermLike };
    return el._xtermInstance!.options.fontSize;
  }, rendererSel(tabId));
}

/** Step the tab's text size by `steps` and wait for the refit to land. */
async function stepTextSize(page: Page, tabId: string, steps: number): Promise<void> {
  const before = await textSize(page, tabId);
  await page.evaluate(
    async ([id, n]) => {
      const { stepTerminalTextSize } = await import("/app/src/services/terminalTextSize.ts");
      stepTerminalTextSize(id, n);
    },
    [tabId, steps] as const
  );
  await expect.poll(() => textSize(page, tabId)).not.toBe(before);
  await settle(page);
  await settle(page);
}

/** Boot the app with a terminal tab holding a long scrollback. */
async function bootTerminal(page: Page): Promise<string> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { terminal: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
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
  const lines = Array.from({ length: 400 }, (_, i) => `row ${i + 1}\r\n`).join("");
  const fill = "\x1b[H\x1b[2J\x1b[3J" + lines;
  await expect
    .poll(
      async () => {
        if ((await viewport(page, tabId)).baseY >= 350) return true;
        await page.evaluate(
          ([session, bytes]) =>
            window.__visual.emit("terminal-output", { session_id: session, data: btoa(bytes) }),
          [VISUAL_SESSION_ID, fill] as const
        );
        await page.waitForTimeout(300);
        return (await viewport(page, tabId)).baseY >= 350;
      },
      { message: "the terminal to hold a long scrollback", timeout: 15_000 }
    )
    .toBe(true);
  return tabId;
}

/**
 * Scroll up to row 100, then change the text size (`steps` of 1 px each). The
 * refit keeps the viewport row; returns it.
 */
async function scrolledUpThenResized(page: Page, tabId: string, steps: number): Promise<number> {
  await callScroll(page, tabId, "scrollToBottom");
  const { viewportY } = await viewport(page, tabId);
  await callScroll(page, tabId, "scrollLines", 100 - viewportY);
  expect((await viewport(page, tabId)).viewportY).toBe(100);
  await stepTextSize(page, tabId, steps);
  return (await viewport(page, tabId)).viewportY;
}

test.describe("scrolling after a text size change", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  for (const steps of [4, -3]) {
    const label = steps > 0 ? "larger" : "smaller";

    test(`the first scroll moves by the asked amount (${label})`, async ({ page }) => {
      const tabId = await bootTerminal(page);
      await page.locator(rendererSel(tabId)).click();

      // scrollLines(1) moves exactly one row.
      let start = await scrolledUpThenResized(page, tabId, steps);
      await callScroll(page, tabId, "scrollLines", 1);
      expect.soft((await viewport(page, tabId)).viewportY, "scrollLines(1)").toBe(start + 1);

      // scrollToLine lands on the asked row.
      start = await scrolledUpThenResized(page, tabId, -steps);
      await callScroll(page, tabId, "scrollToLine", start + 5);
      expect.soft((await viewport(page, tabId)).viewportY, "scrollToLine").toBe(start + 5);

      // scrollToBottom lands at the bottom.
      await scrolledUpThenResized(page, tabId, steps);
      await callScroll(page, tabId, "scrollToBottom");
      const bottom = await viewport(page, tabId);
      expect.soft(bottom.viewportY, "scrollToBottom").toBe(bottom.baseY);

      // One wheel tick moves as far as the next one does.
      start = await scrolledUpThenResized(page, tabId, -steps);
      const box = (await page.locator(rendererSel(tabId)).boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 100);
      await expect.poll(async () => (await viewport(page, tabId)).viewportY).not.toBe(start);
      await settle(page);
      const first = (await viewport(page, tabId)).viewportY - start;
      await page.mouse.wheel(0, 100);
      await expect
        .poll(async () => (await viewport(page, tabId)).viewportY)
        .not.toBe(start + first);
      await settle(page);
      const second = (await viewport(page, tabId)).viewportY - start - first;
      expect
        .soft(first, `first wheel tick moved ${first} rows, the next ${second}`)
        .toBeGreaterThan(0);
      expect.soft(Math.abs(first - second), "first and second wheel tick").toBeLessThanOrEqual(1);
    });
  }
});
