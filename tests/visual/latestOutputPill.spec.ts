/**
 * The "Latest output" pill (#6752), in the rendered app at 800x600 in dark and
 * light: a terminal scrolled up while output keeps arriving shows the pill at
 * its bottom-right with the count of new lines, without moving the viewport.
 * The pill sits inside the terminal and clear of its scroll gutter, and a click
 * scrolls to the bottom, hides it and leaves the focus in the terminal, also
 * right after a text size change (#8507). The text size chip, shown at the
 * same time, sits above the pill (#8498).
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { VISUAL_SESSION_ID } from "./harness/interactionIds";
import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();

interface XtermLike {
  buffer: {
    active: {
      viewportY: number;
      baseY: number;
      length: number;
      getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined;
    };
  };
  options: { fontSize: number };
  scrollLines(n: number): void;
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Emit `data` as terminal output of the visual session. */
async function emit(page: Page, data: string): Promise<void> {
  await page.evaluate(
    ([session, bytes]) =>
      window.__visual.emit("terminal-output", { session_id: session, data: btoa(bytes) }),
    [VISUAL_SESSION_ID, data] as const
  );
}

/** `count` numbered lines, starting at `from`, each ending in a line feed. */
function numberedLines(from: number, count: number, prefix: string): string {
  return Array.from({ length: count }, (_, i) => `${prefix} line ${from + i}\r\n`).join("");
}

/** The terminal's viewport and bottom, read from its xterm. */
function viewport(page: Page, tabId: string): Promise<{ viewportY: number; baseY: number }> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel) as (Element & { _xtermInstance?: XtermLike }) | null;
    const buf = el!._xtermInstance!.buffer.active;
    return { viewportY: buf.viewportY, baseY: buf.baseY };
  }, `[data-testid="terminal-renderer-${tabId}"]`);
}

/** The terminal's text size, read from its xterm. */
function textSize(page: Page, tabId: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel) as (Element & { _xtermInstance?: XtermLike }) | null;
    return el!._xtermInstance!.options.fontSize;
  }, `[data-testid="terminal-renderer-${tabId}"]`);
}

/**
 * Wait until xterm has parsed `text` into the buffer. An emit only stages the
 * output: it reaches xterm in a later frame, one slice at a time
 * (TerminalOutputPump), and xterm parses it in its own timer turns, so a fixed
 * number of frames is not enough on a loaded machine (#8443).
 */
async function waitForBufferText(page: Page, tabId: string, text: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          ([sel, needle]) => {
            const el = document.querySelector(sel) as
              | (Element & { _xtermInstance?: XtermLike })
              | null;
            const buf = el?._xtermInstance?.buffer.active;
            if (!buf) return false;
            for (let y = buf.length - 1; y >= 0; y--) {
              if (buf.getLine(y)?.translateToString(true).includes(needle)) return true;
            }
            return false;
          },
          [`[data-testid="terminal-renderer-${tabId}"]`, text] as const
        ),
      { message: `the terminal to show "${text}"`, timeout: 15_000 }
    )
    .toBe(true);
}

/** Boot the app in `theme` with a terminal tab holding a long scrollback. */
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
  // Emit until the scrollback shows: the output listener attaches just after
  // `create_connection` resolves, so the first emit can land before it. Each
  // emit first clears the screen and the scrollback, so one copy remains.
  const fill = "\x1b[H\x1b[2J\x1b[3J" + numberedLines(1, 200, "build");
  await expect
    .poll(
      async () => {
        if ((await viewport(page, tabId)).baseY >= 150) return true;
        await emit(page, fill);
        await page.waitForTimeout(300);
        return (await viewport(page, tabId)).baseY >= 150;
      },
      { message: "the terminal to hold a long scrollback", timeout: 15_000 }
    )
    .toBe(true);
  return tabId;
}

test.describe("latest output pill", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  for (const theme of ["dark", "light"]) {
    test(`shows while scrolled up with new output and jumps to it (${theme})`, async ({ page }) => {
      const tabId = await bootTerminal(page, theme);
      const pill = page.locator(`[data-testid="terminal-latest-output-${tabId}"]`);
      const renderer = `[data-testid="terminal-renderer-${tabId}"]`;

      // At the bottom, new output shows no pill. Wait until these lines are in
      // the buffer: scrolling up before they land would count them as new.
      await emit(page, numberedLines(201, 5, "build"));
      await waitForBufferText(page, tabId, "build line 205");
      await settle(page);
      await expect(pill).toHaveCount(0);

      // Scroll up and let 30 more lines arrive below.
      await page.locator(renderer).click();
      await page.evaluate((sel) => {
        const el = document.querySelector(sel) as Element & { _xtermInstance?: XtermLike };
        el._xtermInstance!.scrollLines(-60);
      }, renderer);
      await settle(page);
      const before = await viewport(page, tabId);
      expect(before.viewportY).toBeLessThan(before.baseY);
      await emit(page, numberedLines(206, 30, "deploy"));
      await waitForBufferText(page, tabId, "deploy line 235");

      await expect(pill).toBeVisible();
      await expect(pill).toContainText("Latest output");
      await expect(pill).toContainText("30 new lines");
      // No yank: the viewport stays where the user left it.
      expect((await viewport(page, tabId)).viewportY).toBe(before.viewportY);

      // Inside the terminal, clear of the scroll gutter on the right.
      const geometry = await pill.evaluate((el) => {
        const slot = el.closest(".terminal-container")!.getBoundingClientRect();
        const gutter = el.closest(".terminal-container")!.querySelector(".terminal-vscroll-gutter");
        const p = el.getBoundingClientRect();
        return {
          inside:
            p.left >= slot.left && p.right <= slot.right && p.bottom <= slot.bottom && p.top >= 0,
          gutterLeft: gutter ? gutter.getBoundingClientRect().left : slot.right,
          right: p.right,
        };
      });
      expect.soft(geometry.inside, "the pill sits inside the terminal").toBe(true);
      expect
        .soft(geometry.right, "the pill stays clear of the scroll gutter")
        .toBeLessThanOrEqual(geometry.gutterLeft);
      expect
        .soft(
          await page.evaluate(auditLayout, {
            root: `[data-testid="terminal-latest-output-${tabId}"]`,
            styledClasses: STYLED_CLASSES,
          })
        )
        .toEqual([]);

      await settle(page);
      const path = join(SCREENS, "latest-output-pill", `shown--800x600--${theme}.png`);
      await page.screenshot({ path });
      await test.info().attach(`shown (800x600, ${theme})`, { path, contentType: "image/png" });

      // #8498: the text size chip shows above the pill, never on it, and names
      // the reset shortcut. Hold the chip up past its 1.2 s timer.
      await page.evaluate(async (id) => {
        const { installClock } = await import("/app/src/utils/clock.ts");
        const { TERMINAL_TEXT_SIZE_INDICATOR_MS } =
          await import("/app/src/components/Terminal/TerminalTextSizeIndicator.tsx");
        installClock({
          setTimeout: (callback, ms) =>
            ms === TERMINAL_TEXT_SIZE_INDICATOR_MS
              ? (0 as unknown as ReturnType<typeof setTimeout>)
              : globalThis.setTimeout(callback as () => void, ms),
        });
        const { stepTerminalTextSize } = await import("/app/src/services/terminalTextSize.ts");
        stepTerminalTextSize(id, 1);
      }, tabId);
      const chip = page.locator(
        ".terminal-container:not(.terminal-container--hidden) [data-testid=terminal-text-size-indicator]"
      );
      await expect(chip).toBeVisible();
      await expect(chip).toHaveText(/^Text \d+ px · (Cmd|Ctrl)\+0 resets$/);
      await expect(pill).toBeVisible();
      const [chipBox, pillBox] = [await chip.boundingBox(), await pill.boundingBox()];
      const disjoint =
        chipBox!.y + chipBox!.height <= pillBox!.y ||
        pillBox!.y + pillBox!.height <= chipBox!.y ||
        chipBox!.x + chipBox!.width <= pillBox!.x ||
        pillBox!.x + pillBox!.width <= chipBox!.x;
      expect(disjoint, `chip ${JSON.stringify(chipBox)} and pill ${JSON.stringify(pillBox)}`).toBe(
        true
      );
      expect(chipBox!.y + chipBox!.height, "the chip sits above the pill").toBeLessThanOrEqual(
        pillBox!.y
      );
      await settle(page);
      const withChip = join(SCREENS, "latest-output-pill", `with-text-size--800x600--${theme}.png`);
      await page.screenshot({ path: withChip });
      await test.info().attach(`with text size chip (800x600, ${theme})`, {
        path: withChip,
        contentType: "image/png",
      });

      // Step the text size once more, off the setting: the jump must still land
      // at the bottom right after the refit (#8507).
      const sizeBefore = await textSize(page, tabId);
      await page.evaluate(
        ([id, size]) => window.__visual.store.getState().setTabTextSize(id, size),
        [tabId, sizeBefore + 2] as const
      );
      await expect.poll(() => textSize(page, tabId)).toBe(sizeBefore + 2);
      await settle(page);
      expect(await pill.isVisible(), "the pill is still shown after the refit").toBe(true);

      // A click jumps to the bottom, hides the pill and keeps the focus.
      await pill.click();
      await expect(pill).toHaveCount(0);
      await expect
        .poll(async () => {
          const v = await viewport(page, tabId);
          return v.viewportY === v.baseY;
        })
        .toBe(true);
      expect(
        await page.evaluate(() => document.activeElement?.closest(".xterm") !== null),
        "the terminal keeps the focus"
      ).toBe(true);
    });
  }
});
