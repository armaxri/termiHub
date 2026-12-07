/**
 * The terminal search bar's states (#6543, after #6527), in the rendered app at
 * the minimum window and the usual one, in dark and light: empty, a found match
 * (`x/N`), "Invalid pattern" after an incomplete regex `(`, and "No results"
 * (#6621).
 *
 * While the bar is open the terminal starts below it, so it never covers the
 * first rows, nor a match on them (#6621).
 *
 * The count slot sits between the field and the toggles in a right-anchored
 * bar, so a count text wider than its slot widens the bar to the left. The
 * field's left edge must not move between the valid and the invalid state,
 * or each `(` or `[` typed jolts the field under the caret. "Invalid pattern"
 * is said in the error colour, and the field is marked invalid.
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
const BAR = ".terminal-search-bar";
const INPUT = `${BAR} input[aria-label="Find in terminal"]`;
const COUNT = ".terminal-search-bar__count";

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot the app in `theme` with a terminal tab holding a few lines to find. */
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
  // Each emit first clears the screen and the scrollback, so a repeated emit
  // (below) still leaves one copy and the search finds exactly 2 matches.
  const lines =
    "\x1b[H\x1b[2J\x1b[3J" +
    [
      "$ make deploy",
      "building web tier ... ok",
      "error: upstream timed out",
      "retrying in 5s",
      "error: upstream timed out",
      "deploy finished with 2 errors",
      "$ ",
    ].join("\r\n");
  const text = () =>
    page.evaluate((sel) => {
      interface XtermLike {
        buffer: {
          active: {
            length: number;
            getLine(i: number): { translateToString(trim: boolean): string } | undefined;
          };
        };
      }
      const el = document.querySelector(sel) as (Element & { _xtermInstance?: XtermLike }) | null;
      const buffer = el?._xtermInstance?.buffer.active;
      if (!buffer) return "";
      return Array.from({ length: buffer.length }, (_, i) =>
        buffer.getLine(i)?.translateToString(true)
      ).join("\n");
    }, `[data-testid="terminal-renderer-${tabId}"]`);
  // Emit until the text shows: the output listener attaches just after
  // `create_connection` resolves, so the first emit can land before it. Each
  // try first waits a moment for the last emit, so the lines land once.
  await expect
    .poll(
      async () => {
        const shown = await text();
        if (shown.includes("upstream timed out")) return shown;
        await page.evaluate(
          ([session, data]) =>
            window.__visual.emit("terminal-output", { session_id: session, data: btoa(data) }),
          [VISUAL_SESSION_ID, lines] as const
        );
        await page.waitForTimeout(300);
        return text();
      },
      { message: "the terminal to show its output", timeout: 15_000 }
    )
    .toContain("upstream timed out");
  return tabId;
}

/** The field's and the bar's rects, rounded to 0.1px. */
async function geometry(page: Page): Promise<{ input: number[]; bar: number[] }> {
  const rect = async (selector: string) => {
    const b = (await page.locator(selector).boundingBox())!;
    return [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10);
  };
  return { input: await rect(INPUT), bar: await rect(BAR) };
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  for (const theme of ["dark", "light"]) {
    test.describe(`terminal search at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shoot(page: Page, name: string): Promise<void> {
        await settle(page);
        const path = join(SCREENS, "terminal-search", `${name}--${size}--${theme}.png`);
        await page.screenshot({ path });
        await test.info().attach(`${name} (${size}, ${theme})`, { path, contentType: "image/png" });
      }

      test("empty, found, invalid pattern and no results, with the field held in place", async ({
        page,
      }) => {
        const tabId = await bootTerminal(page, theme);
        await page.evaluate(
          (id) => window.__visual.store.getState().setTerminalSearchVisible(id, true),
          tabId
        );
        const input = page.locator(INPUT);
        await expect(input).toBeFocused();
        await expect(page.locator(COUNT)).toHaveText("");
        expect
          .soft(await page.evaluate(auditLayout, { root: BAR, styledClasses: STYLED_CLASSES }))
          .toEqual([]);
        // The terminal starts below the bar instead of under it (#6621).
        const barBottom = await page
          .locator(BAR)
          .evaluate((el) => el.getBoundingClientRect().bottom);
        await expect
          .poll(
            () =>
              page
                .locator(`[data-testid="terminal-renderer-${tabId}"]`)
                .evaluate((el) => el.getBoundingClientRect().top),
            { message: "the terminal starts below the search bar" }
          )
          .toBeGreaterThanOrEqual(barBottom);
        await shoot(page, "empty");

        await input.fill("upstream");
        await expect(page.locator(COUNT)).toHaveText("1/2");
        await expect(input).not.toHaveAttribute("aria-invalid", "true");
        const found = await geometry(page);
        expect
          .soft(await page.evaluate(auditLayout, { root: BAR, styledClasses: STYLED_CLASSES }))
          .toEqual([]);
        await shoot(page, "found");

        // An incomplete regex: the count slot says so, in the error colour.
        await page.locator(`${BAR} [aria-label="Use regular expression"]`).click();
        await input.fill("upstream (");
        const count = page.locator(COUNT);
        await expect(count).toHaveText("Invalid pattern");
        await expect(input).toHaveAttribute("aria-invalid", "true");
        const colors = await count.evaluate((el) => {
          const probe = document.createElement("span");
          probe.style.color = "var(--color-error)";
          el.parentElement!.appendChild(probe);
          const error = getComputedStyle(probe).color;
          probe.remove();
          return { got: getComputedStyle(el).color, error };
        });
        expect.soft(colors.got, "Invalid pattern is in --color-error").toBe(colors.error);
        const clipped = await count.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
        expect.soft(clipped, "Invalid pattern is cut").toBe(false);
        const invalid = await geometry(page);
        expect
          .soft(invalid.input, "the field does not move between the found and invalid states")
          .toEqual(found.input);
        expect.soft(invalid.bar, "the bar keeps its size and place").toEqual(found.bar);
        expect
          .soft(await page.evaluate(auditLayout, { root: BAR, styledClasses: STYLED_CLASSES }))
          .toEqual([]);
        await shoot(page, "invalid-pattern");

        // A valid pattern that matches nothing says so (#6621).
        await input.fill("no such text");
        await expect(count).toHaveText("No results");
        await expect(input).not.toHaveAttribute("aria-invalid", "true");
        expect
          .soft(await page.evaluate(auditLayout, { root: BAR, styledClasses: STYLED_CLASSES }))
          .toEqual([]);
        await shoot(page, "no-results");
      });
    });
  }
}
