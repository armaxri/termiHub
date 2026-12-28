/**
 * The terminal search bar's states (#6543, after #6527), in the rendered app at
 * the minimum window and the usual one, in dark and light: empty, a found match
 * (`x of N`), "Invalid pattern" after an incomplete regex `(`, "No matches"
 * (#6621), and a count capped at the match limit, "N of 5,000+" (#9457).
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
import { decodePng } from "./glyphSample";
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
const INPUT = `${BAR} input[aria-label="Search terminal output"]`;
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

      test("empty, found, invalid pattern, no results and capped, with the field held in place", async ({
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
        await expect(page.locator(COUNT)).toHaveText("1 of 2");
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
        await expect(count).toHaveText("No matches");
        await expect(input).not.toHaveAttribute("aria-invalid", "true");
        // Nothing to go to: Previous and Next are off (#8493).
        await expect(page.locator(`${BAR} [aria-label^="Previous match"]`)).toBeDisabled();
        await expect(page.locator(`${BAR} [aria-label^="Next match"]`)).toBeDisabled();
        expect
          .soft(await page.evaluate(auditLayout, { root: BAR, styledClasses: STYLED_CLASSES }))
          .toEqual([]);
        await shoot(page, "no-results");

        // More matches than the bar counts: the count says so (#9457). 1,300
        // lines of five "x" each are 6,500 matches, past the 5,000 limit.
        const many = "\x1b[H\x1b[2J\x1b[3J" + Array(1300).fill("x x x x x").join("\r\n");
        await page.evaluate(
          ([session, data]) =>
            window.__visual.emit("terminal-output", { session_id: session, data: btoa(data) }),
          [VISUAL_SESSION_ID, many] as const
        );
        await input.fill("x");
        await expect(count).toHaveText(/^(\d+ of 5,000\+|5,000\+ matches)$/);
        expect.soft(await count.evaluate((el) => el.scrollWidth > el.clientWidth + 1)).toBe(false);
        expect
          .soft(await page.evaluate(auditLayout, { root: BAR, styledClasses: STYLED_CLASSES }))
          .toEqual([]);
        await shoot(page, "capped-count");
      });
    });
  }
}

/**
 * Find in a split pane (#9860): after one Split right at 800x600 each pane is
 * about 240 px wide, and a dragged divider stops at the 160 px panel minimum.
 * In both the field keeps at least 120 px, so the query shows, the options
 * fold into one "Find options" menu, and Previous, Next and Close stay inside
 * the pane, with nothing in the bar overflowing.
 */
for (const theme of ["dark", "light"]) {
  test.describe(`terminal search in a split pane at 800x600, ${theme}`, () => {
    test.use({ viewport: { width: 800, height: 600 } });

    /** Check the bar fits the pane holding `tabId`, then shoot it. */
    async function checkFits(page: Page, name: string): Promise<void> {
      await settle(page);
      const fit = await page.evaluate(
        ({ bar }) => {
          const el = document.querySelector<HTMLElement>(bar)!;
          const slot = el.closest<HTMLElement>(".terminal-context-trigger")!;
          const rect = (sel: string) => el.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
          const pane = slot.getBoundingClientRect();
          const inside = (r: DOMRect) =>
            r.width > 0 && r.left >= pane.left - 0.5 && r.right <= pane.right + 0.5;
          return {
            pane: pane.width,
            field: el.querySelector("input")!.getBoundingClientRect().width,
            overflow: el.scrollWidth - el.clientWidth,
            next: inside(rect('[aria-label="Next match"]')),
            previous: inside(rect('[aria-label="Previous match"]')),
            close: inside(rect('[aria-label="Close search"]')),
            options: inside(rect('[aria-label="Find options"]')),
            bar: inside(el.getBoundingClientRect()),
          };
        },
        { bar: BAR }
      );
      const report = JSON.stringify(fit);
      expect.soft(fit.field, `the field keeps 120 px, ${report}`).toBeGreaterThanOrEqual(120);
      expect.soft(fit.overflow, `nothing overflows the bar, ${report}`).toBeLessThanOrEqual(0);
      for (const key of ["bar", "previous", "next", "close", "options"] as const) {
        expect.soft(fit[key], `${key} inside the pane, ${report}`).toBe(true);
      }
      const path = join(SCREENS, "terminal-search", `${name}--800x600--${theme}.png`);
      await page.screenshot({ path });
      await test.info().attach(`${name} (${theme})`, { path, contentType: "image/png" });
    }

    test("the field, Previous, Next and Close fit a 240 px and a 160 px pane", async ({ page }) => {
      const tabId = await bootTerminal(page, theme);
      await page.evaluate(() => {
        const s = window.__visual.store.getState();
        s.splitPanel("horizontal");
        s.addTab("Other", "local", { type: "local", config: {} }, { contentType: "terminal" });
      });
      await expect(page.locator('[data-testid^="panel-content-"]')).toHaveCount(2);
      await page.evaluate(
        (id) => window.__visual.store.getState().setTerminalSearchVisible(id, true),
        tabId
      );
      const input = page.locator(INPUT);
      await expect(input).toBeFocused();
      await input.fill("upstream");
      await expect(page.locator(COUNT)).toHaveText("1 of 2");
      await expect(input).toHaveValue("upstream");
      // The inline toggles are folded away; the menu holds them, ticked.
      await expect(page.locator(`${BAR} [aria-label="Match case"]`)).toBeHidden();
      await checkFits(page, "split-pane");

      await page.locator(`${BAR} [aria-label="Find options"]`).click();
      const regex = page.getByRole("menuitemcheckbox", { name: /Use regular expression/ });
      await expect(regex).toHaveAttribute("aria-checked", "false");
      await shootOptions(page);
      await regex.click();
      await expect(page.getByRole("menu")).toBeHidden();
      await expect(page.locator(BAR)).toBeVisible();

      // Drag the divider left until the find pane stops at its minimum.
      const handle = page.locator('.split-view__resize-handle[aria-orientation="vertical"]');
      const box = (await handle.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(10, box.y + box.height / 2, { steps: 10 });
      await page.mouse.up();
      await checkFits(page, "minimum-pane");
    });

    async function shootOptions(page: Page): Promise<void> {
      await settle(page);
      const path = join(SCREENS, "terminal-search", `split-pane-options--800x600--${theme}.png`);
      await page.screenshot({ path });
      await test.info().attach(`split-pane options (${theme})`, { path, contentType: "image/png" });
    }
  });
}

/** WCAG contrast ratio of two RGB triples. */
function contrast(a: number[], b: number[]): number {
  const lum = (c: number[]) => {
    const [r, g, bl] = c.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** A cell run's fill (its most common colour) and its text (the pixel farthest from the fill). */
interface CellRunColors {
  fill: number[];
  ink: number[];
}

/** Where a run of `width` cells at (`col`, `row`) is drawn, in CSS pixels. */
async function cellRunClip(
  page: Page,
  tabId: string,
  col: number,
  row: number,
  width: number
): Promise<{ x: number; y: number; width: number; height: number }> {
  return page.evaluate(
    ({ id, col, row, width }) => {
      interface XtermLike {
        _core: {
          _renderService: { dimensions: { css: { cell: { width: number; height: number } } } };
        };
      }
      const el = document.querySelector(`[data-testid="terminal-renderer-${id}"]`) as
        | (Element & { _xtermInstance?: XtermLike })
        | null;
      const screen = el?.querySelector(".xterm-screen");
      const cell = el?._xtermInstance?._core._renderService.dimensions.css.cell;
      if (!screen || !cell) throw new Error("terminal not mounted");
      const rect = screen.getBoundingClientRect();
      return {
        x: rect.left + col * cell.width,
        y: rect.top + row * cell.height,
        width: width * cell.width,
        height: cell.height,
      };
    },
    { id: tabId, col, row, width }
  );
}

/** Read a cell run's fill and text colours from the rendered page. */
async function cellRunColors(
  page: Page,
  clip: { x: number; y: number; width: number; height: number }
): Promise<CellRunColors> {
  // Skip the run's outer pixel so a match outline does not count as its fill.
  const inner = { x: clip.x + 2, y: clip.y + 2, width: clip.width - 4, height: clip.height - 4 };
  const pixels = await decodePng(
    page,
    await page.screenshot({ clip: inner, animations: "disabled" })
  );
  const counts = new Map<string, number>();
  for (let i = 0; i < pixels.data.length; i += 4) {
    const key = `${pixels.data[i]},${pixels.data[i + 1]},${pixels.data[i + 2]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const fill = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])[0][0]
    .split(",")
    .map(Number);
  let ink = fill;
  for (const key of counts.keys()) {
    const rgb = key.split(",").map(Number);
    if (contrast(rgb, fill) > contrast(ink, fill)) ink = rgb;
  }
  return { fill, ink };
}

/**
 * The current match is its own, strongest mark (#8493): never the selection's
 * look, stronger than the other matches, with readable text — 4.5:1, or 7:1
 * under a high-contrast theme — in all four main themes. Measured from the
 * rendered pixels.
 */
for (const theme of ["dark", "light", "high-contrast-dark", "high-contrast-light"]) {
  test.describe(`terminal search current match, ${theme}`, () => {
    test.use({ viewport: { width: 800, height: 600 } });

    test("the current match stands apart from the other matches and a selection", async ({
      page,
    }) => {
      const minText = theme.startsWith("high-contrast") ? 7 : 4.5;
      const tabId = await bootTerminal(page, theme);
      await page.evaluate(
        (id) => window.__visual.store.getState().setTerminalSearchVisible(id, true),
        tabId
      );
      const input = page.locator(INPUT);
      await input.fill("upstream");
      await expect(page.locator(COUNT)).toHaveText("1 of 2");
      await settle(page);
      await page
        .locator(`[data-testid="terminal-renderer-${tabId}"]`)
        .evaluate(() => new Promise((r) => setTimeout(r, 300)));

      // "error: upstream timed out" on rows 2 and 4; the match starts at column 7.
      const currentClip = await cellRunClip(page, tabId, 7, 2, 8);
      const otherClip = await cellRunClip(page, tabId, 7, 4, 8);
      const current = await cellRunColors(page, currentClip);
      const other = await cellRunColors(page, otherClip);
      const plain = await cellRunColors(page, await cellRunClip(page, tabId, 18, 2, 4));
      const path = join(SCREENS, "terminal-search", `current-match--800x600--${theme}.png`);
      await page.screenshot({ path });
      await test.info().attach(`current match (${theme})`, { path, contentType: "image/png" });

      const background = plain.fill;
      const report = JSON.stringify({ current, other, background });
      expect
        .soft(contrast(current.ink, current.fill), `current match text, ${report}`)
        .toBeGreaterThanOrEqual(minText);
      expect
        .soft(
          contrast(current.fill, background),
          `current match stronger than the others, ${report}`
        )
        .toBeGreaterThan(contrast(other.fill, background));
      expect
        .soft(contrast(other.ink, other.fill), `other match text, ${report}`)
        .toBeGreaterThanOrEqual(minText);

      // A selection the user makes looks different from the current match.
      await page.evaluate((id) => {
        interface XtermLike {
          select(col: number, row: number, length: number): void;
        }
        const el = document.querySelector(`[data-testid="terminal-renderer-${id}"]`) as
          | (Element & { _xtermInstance?: XtermLike })
          | null;
        el?._xtermInstance?.select(0, 5, 6);
      }, tabId);
      await settle(page);
      const selection = await cellRunColors(page, await cellRunClip(page, tabId, 0, 5, 6));
      const distance = current.fill.reduce((sum, c, i) => sum + Math.abs(c - selection.fill[i]), 0);
      expect
        .soft(distance, `current match vs selection, ${JSON.stringify({ current, selection })}`)
        .toBeGreaterThan(60);
    });
  });
}
