/**
 * Failed Transfers rows (#6543, after #6522): why a transfer failed, under its
 * name, in `--color-error` at `--font-size-xs`.
 *
 * - In a gallery (harness/failed-transfers.html) of the real row, wide at two
 *   widths and compact, in every built-in theme: a short reason fits and is
 *   no tab stop; a long permanent reason with a typed cause reads plainly
 *   (#9130), is a tab stop, and opens a tooltip with the engine's words on
 *   focus. Its "Retry won't
 *   help" hint is its own line under the reason (#6553), never cut, and stays
 *   visible however the reason is cut. No row is wider than its list. In the
 *   Transfers panel the reason is one line (#8311). Rows follow the meaning
 *   map (#8316): a failed status shows the failure octagon in the failure
 *   tone, Cancel draws the stop square, and a cancelled bar is neutral.
 * - In the rendered app at the minimum window and the usual one, in dark and
 *   light: the docked Transfers panel with the same rows, the hint visible
 *   under the long reason, and the long reason's tooltip on hover. The running
 *   failed rows are listed first (#8474), and the running transfer's Pause and
 *   Cancel still lie inside the capped list (#6599); rows below the fold are
 *   counted in the footer. The long
 *   failed row's hint lies inside the list's box without scrolling (#8311),
 *   checked by geometry since `toBeVisible()` ignores clipping by the list. The
 *   header names the failed count with the failure glyph (#8310).
 * - A long queue (14 rows) at both sizes: every row lays its cells on one
 *   column grid (#8473), so the bar, the percent and the status line up; no
 *   name is cut while its path has room; the header names the paused row apart
 *   (#8474), the failed row is the first row, a paused bar is neutral, and the
 *   "Retry won't help" row offers Retry only after Remove.
 * - The row menu (#10183) at both sizes: a finished upload's right-click menu
 *   offers Reveal in file browser and its path; a failure's "…" offers Retry,
 *   Copy error and Remove last. Each menu lies inside the window.
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import {
  FAILED_TRANSFERS,
  LONG_REASON_ID,
  LONG_REASON_LOCAL_PATH,
  MANY_TRANSFERS,
} from "./harness/failedTransfers";
import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { middleEllipsisProblems } from "./middleEllipsisAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const THEMES = ["dark", "light", "solarized-dark", "solarized-light"] as const;
const REASON = "[data-testid=transfer-row-reason]";
const HINT = "[data-testid=transfer-row-hint]";
const LONG_REASON_START = "Permission denied (os error 13)";
/** The plain end of the typed long reason (#9130), readable in the row. */
const LONG_REASON_END = "on this computer: you don't have permission.";
const LONG_HINT = "Retry won't help until the permissions allow it.";
const TOOLTIP = ".ui-tooltip__content";
const LONG_NAME = (FAILED_TRANSFERS[LONG_REASON_ID] as { name: string }).name;
const SHORT_NAME = (FAILED_TRANSFERS["visual-transfer-short"] as { name: string }).name;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Per failed row of one gallery cell: what its reason line looks like. */
interface ReasonReport {
  name: string;
  text: string;
  color: string;
  errorColor: string;
  fontSize: string;
  xsFontSize: string;
  cut: boolean;
  tabStop: boolean;
  rowOverflows: boolean;
  /** The hint line of the row, or `null` when the row has none. */
  hint: {
    text: string;
    cut: boolean;
    /** Laid out with a height, inside its row, and not clipped by it. */
    visible: boolean;
    /** Starts below the reason's box, so it is its own line. */
    belowReason: boolean;
    insideReason: boolean;
  } | null;
}

test.describe("failed transfer rows gallery", () => {
  test.use({ viewport: { width: 1340, height: 900 } });

  for (const theme of THEMES) {
    test(`reasons are legible and cut with a tooltip in ${theme}`, async ({ page }, testInfo) => {
      await page.goto(`/tests/visual/harness/failed-transfers.html?theme=${theme}`);
      const gallery = page.locator("[data-testid=failed-transfers-gallery]");
      await gallery.waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await settle(page);

      for (const cell of ["wide", "wide-narrow", "compact"]) {
        const reports: ReasonReport[] = await page
          .locator(`[data-testid=ftg-cell-${cell}]`)
          .evaluate(
            (root, sel) => {
              const probe = (value: string, prop: "color" | "fontSize") => {
                const span = document.createElement("span");
                span.style[prop] = value;
                root.appendChild(span);
                const got = getComputedStyle(span)[prop];
                span.remove();
                return got;
              };
              const list = root.querySelector<HTMLElement>(".transfer-queue, .ftg-compact")!;
              return Array.from(root.querySelectorAll<HTMLElement>(sel.reason)).map((reason) => {
                const cs = getComputedStyle(reason);
                const row = reason.closest<HTMLElement>("[data-testid=transfer-row]")!;
                const hintEl = row.querySelector<HTMLElement>(sel.hint);
                const hintBox = hintEl?.getBoundingClientRect();
                const rowBox = row.getBoundingClientRect();
                const reasonBox = reason.getBoundingClientRect();
                return {
                  name: row.querySelector("[data-testid=transfer-row-name]")?.textContent ?? "",
                  text: reason.textContent ?? "",
                  color: cs.color,
                  errorColor: probe("var(--color-error)", "color"),
                  fontSize: cs.fontSize,
                  xsFontSize: probe("var(--font-size-xs)", "fontSize"),
                  cut: reason.scrollHeight > reason.clientHeight + 1,
                  tabStop: reason.tabIndex === 0,
                  rowOverflows:
                    row.getBoundingClientRect().right > list.getBoundingClientRect().right + 1 ||
                    row.scrollWidth > row.clientWidth + 1,
                  hint:
                    hintEl && hintBox
                      ? {
                          text: hintEl.textContent ?? "",
                          cut:
                            hintEl.scrollHeight > hintEl.clientHeight + 1 ||
                            hintEl.scrollWidth > hintEl.clientWidth + 1,
                          visible:
                            getComputedStyle(hintEl).visibility === "visible" &&
                            hintBox.width > 0 &&
                            hintBox.height > 0 &&
                            hintBox.top >= rowBox.top - 1 &&
                            hintBox.bottom <= rowBox.bottom + 1 &&
                            hintBox.left >= rowBox.left - 1 &&
                            hintBox.right <= rowBox.right + 1,
                          belowReason: hintBox.top >= reasonBox.bottom - 1,
                          insideReason: reason.contains(hintEl),
                        }
                      : null,
                };
              });
            },
            { reason: REASON, hint: HINT }
          );

        expect(reports.length, `${theme} / ${cell}: two failed rows with a reason`).toBe(2);
        for (const r of reports) {
          const where = `${theme} / ${cell} / ${r.name}`;
          expect.soft(r.color, `${where}: reason in --color-error`).toBe(r.errorColor);
          expect.soft(r.fontSize, `${where}: reason at --font-size-xs`).toBe(r.xsFontSize);
          expect.soft(r.rowOverflows, `${where}: the row fits its list`).toBe(false);
          // A tab stop exactly when the tooltip says more: when cut, or when it
          // holds the engine's words behind a typed reason (#9130).
          const more = r.cut || r.name === LONG_NAME;
          expect.soft(r.tabStop, `${where}: a tab stop only when the tooltip says more`).toBe(more);
        }
        const short = reports.find((r) => r.name === "deploy.tar.gz")!;
        expect.soft(short.cut, `${theme} / ${cell}: the short reason fits`).toBe(false);
        expect.soft(short.text).toBe("Connection reset by peer.");
        // A transient cause: Retry may help, so no hint.
        expect.soft(short.hint, `${theme} / ${cell}: the short reason has no hint`).toBeNull();
        // #9135: the failed in-place upload says the remote file may be partly
        // written, on its own line in the row, never cut.
        const leftover = await page
          .locator(`[data-testid=ftg-cell-${cell}] [data-testid=transfer-row-leftover]`)
          .evaluate((el) => {
            const row = el.closest<HTMLElement>("[data-testid=transfer-row]")!;
            const box = el.getBoundingClientRect();
            const rowBox = row.getBoundingClientRect();
            return {
              text: el.textContent ?? "",
              cut: el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1,
              inside:
                box.height > 0 && box.top >= rowBox.top - 1 && box.bottom <= rowBox.bottom + 1,
            };
          });
        const leftoverAt = `${theme} / ${cell}: the in-place note`;
        expect
          .soft(leftover.text, leftoverAt)
          .toContain("the remote file may be left partly written");
        expect.soft(leftover.cut, `${leftoverAt} is never cut`).toBe(false);
        expect.soft(leftover.inside, `${leftoverAt} lies in its row`).toBe(true);
        const long = reports.find((r) => r.name === LONG_NAME)!;
        // The typed reason is worded plainly, without the OS code (#9130); the
        // hint is its own element (#6553).
        expect.soft(long.text).toContain(LONG_REASON_END);
        expect.soft(long.text).not.toContain(LONG_REASON_START);
        expect
          .soft(long.text, `${theme} / ${cell}: the hint is not in the reason`)
          .not.toContain("Retry won't help");
        const hint = long.hint;
        expect.soft(hint, `${theme} / ${cell}: the long reason has a hint`).not.toBeNull();
        if (hint) {
          const at = `${theme} / ${cell}: the hint`;
          expect.soft(hint.text, at).toBe(LONG_HINT);
          expect.soft(hint.insideReason, `${at} is outside the reason`).toBe(false);
          expect.soft(hint.belowReason, `${at} is its own line under the reason`).toBe(true);
          expect.soft(hint.cut, `${at} is never cut`).toBe(false);
          // Most of all where the reason is cut: the actionable part stays in view.
          expect.soft(hint.visible, `${at} is visible in its row`).toBe(true);
        }
      }

      // #8316: the rows follow the meaning map in every cell.
      for (const cell of ["wide", "wide-narrow", "compact"]) {
        const marks = await page.locator(`[data-testid=ftg-cell-${cell}]`).evaluate((root) => {
          const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-testid=transfer-row]"));
          const byState = (cls: string) =>
            rows.filter((r) => r.querySelector(`.transfer-row__status--${cls}`));
          const errorProbe = document.createElement("span");
          errorProbe.style.color = "var(--color-error)";
          root.appendChild(errorProbe);
          const errorColor = getComputedStyle(errorProbe).color;
          errorProbe.remove();
          const failedGlyphs = byState("failed").map((r) => {
            const svg = r.querySelector<SVGElement>("[data-testid=transfer-row-failed-glyph]");
            return svg
              ? {
                  octagon: svg.classList.contains("lucide-octagon-x"),
                  toned: getComputedStyle(svg).color === errorColor,
                }
              : null;
          });
          const cancelIcon = root.querySelector("[data-testid=transfer-cancel] svg");
          const cancelledBar = byState("cancelled")[0]?.querySelector("[role=progressbar]");
          const fill = cancelledBar?.querySelector<HTMLElement>(".ui-progress__fill");
          return {
            failedGlyphs,
            cancelIsStop:
              cancelIcon?.classList.contains("lucide-stop") === true &&
              cancelIcon.getAttribute("fill") === "currentColor",
            cancelledBarNeutral: cancelledBar?.classList.contains("ui-progress--neutral") ?? false,
            cancelledFillIsError: fill
              ? getComputedStyle(fill).backgroundColor === errorColor
              : true,
            cancelledGlyph: byState("cancelled")[0]?.querySelector(
              "[data-testid=transfer-row-failed-glyph]"
            )
              ? true
              : false,
            // #8393: a cancelled status draws the stop square in its own neutral tone.
            cancelledStop: (() => {
              const row = byState("cancelled")[0];
              const svg = row?.querySelector<SVGElement>(
                "[data-testid=transfer-row-cancelled-glyph]"
              );
              const status = row?.querySelector<HTMLElement>(".transfer-row__status");
              if (!svg || !status) return null;
              return {
                square: svg.classList.contains("lucide-stop"),
                neutral: getComputedStyle(svg).color === getComputedStyle(status).color,
              };
            })(),
          };
        });
        const where = `${theme} / ${cell}`;
        expect
          .soft(marks.failedGlyphs, `${where}: failed statuses show the toned octagon`)
          .toEqual([
            { octagon: true, toned: true },
            { octagon: true, toned: true },
          ]);
        expect.soft(marks.cancelIsStop, `${where}: Cancel draws the stop square`).toBe(true);
        expect.soft(marks.cancelledBarNeutral, `${where}: a cancelled bar is neutral`).toBe(true);
        expect.soft(marks.cancelledFillIsError, `${where}: a cancelled bar is not red`).toBe(false);
        expect.soft(marks.cancelledGlyph, `${where}: no failure glyph when cancelled`).toBe(false);
        expect
          .soft(marks.cancelledStop, `${where}: a cancelled status shows the neutral stop square`)
          .toEqual({ square: true, neutral: true });
      }

      const issues = await page.evaluate(auditLayout, {
        root: "[data-testid=failed-transfers-gallery]",
        styledClasses: STYLED_CLASSES,
      });
      expect.soft(issues, `${theme}: layout audit`).toEqual([]);

      const file = join(SCREENS, "failed-transfers", `gallery-${theme}.png`);
      await gallery.screenshot({ path: file });
      await testInfo.attach(`failed transfers (${theme})`, {
        path: file,
        contentType: "image/png",
      });

      // Keyboard: the cut reason of the compact row opens its tooltip on focus.
      const compactLong = page
        .locator("[data-testid=ftg-cell-compact] [data-testid=transfer-row]")
        .filter({ hasText: LONG_NAME })
        .locator(REASON);
      await compactLong.focus();
      const tooltip = page.locator(TOOLTIP);
      await expect(tooltip).toBeVisible();
      // The tooltip still carries the whole text: the reason and its hint.
      await expect(tooltip).toContainText(LONG_REASON_START);
      await expect(tooltip).toContainText(LONG_HINT);
      const box = (await tooltip.boundingBox())!;
      const viewport = page.viewportSize()!;
      expect
        .soft(box.x >= 0 && box.x + box.width <= viewport.width, "tooltip on screen")
        .toBe(true);
      const focused = join(SCREENS, "failed-transfers", `compact-tooltip-${theme}.png`);
      await page.screenshot({ path: focused });
      await testInfo.attach(`compact reason tooltip (${theme})`, {
        path: focused,
        contentType: "image/png",
      });
    });
  }
});

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  for (const theme of ["dark", "light"]) {
    test.describe(`failed transfers panel at ${size}, ${theme}`, () => {
      test.use({ viewport });

      test("the docked panel and the long reason's tooltip on hover", async ({ page }) => {
        await page.addInitScript((transfers) => {
          window.__VISUAL_SCENARIO__ = { transfers };
        }, FAILED_TRANSFERS);
        await page.goto("/tests/visual/harness/index.html");
        await page.waitForFunction(() => window.__visual !== undefined);
        await page.locator("[data-testid=sidebar]").waitFor();
        await page.evaluate((t) => window.__visual.applyTheme(t), theme);

        const panel = page.locator("[data-testid=transfer-queue]");
        await expect(panel).toBeVisible();
        await expect(panel.locator(REASON)).toHaveCount(2);
        // Only the permanent failure has a hint, outside its reason.
        await expect(panel.locator(HINT)).toHaveCount(1);
        const summary = page.locator("[data-testid=transfer-queue-summary]");
        await expect(summary).toContainText("2 failed");
        // #8310: the failed count carries the failure glyph.
        await expect(
          summary.locator("[data-testid=transfer-summary-failed] svg.ui-meaning-tone--failure")
        ).toHaveCount(1);
        const issues = await page.evaluate(auditLayout, {
          root: "[data-testid=transfer-queue]",
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues, "transfers panel layout").toEqual([]);
        // Park the pointer off every hover target. Not the top-left corner: that is the
        // Connections button, whose tooltip opens when the run is slow and then stays
        // open over the hover below, and the reason's own tooltip never shows.
        await parkPointer(page);
        await expect(page.locator(TOOLTIP)).toHaveCount(0);
        await settle(page);
        const path = join(SCREENS, "failed-transfers", `panel--${size}--${theme}.png`);
        await page.screenshot({ path });
        await test.info().attach(`panel (${size}, ${theme})`, { path, contentType: "image/png" });

        // #8393: Retry failed counts only what a retry may fix: the permission
        // failure says Retry won't help, so it is skipped. Cancel all draws the stop square.
        await expect(panel.locator("[data-testid=transfer-retry-failed]")).toHaveText(
          "Retry failed (1)"
        );
        await expect(
          panel.locator("[data-testid=transfer-cancel-all] svg.lucide-stop")
        ).toHaveCount(1);

        // #8392: a failed row's status is one line beside its glyph, even at the
        // minimum window, and a finished row has no empty speed or ETA cells.
        const statuses = await panel.locator(".transfer-row__status--failed").evaluateAll((els) =>
          els.map((el) => {
            const box = el.getBoundingClientRect();
            // One line of text is under two font sizes tall; two lines are over it.
            const fontSize = parseFloat(getComputedStyle(el).fontSize);
            const glyph = el.querySelector("svg")!.getBoundingClientRect();
            return {
              text: el.textContent ?? "",
              oneLine: box.height < fontSize * 2,
              glyphBeside:
                glyph.right <= box.left + glyph.width + 2 &&
                glyph.top >= box.top - 1 &&
                glyph.bottom <= box.bottom + 1,
            };
          })
        );
        expect(statuses.map((s) => s.text)).toContain("failed after 3 tries");
        for (const st of statuses) {
          expect.soft(st.oneLine, `"${st.text}" is on one line`).toBe(true);
          expect.soft(st.glyphBeside, `"${st.text}" has its glyph beside it`).toBe(true);
        }
        const settled = panel.locator(".transfer-row--settled");
        await expect(settled).toHaveCount(2);
        await expect(settled.locator(".transfer-row__speed, .transfer-row__eta")).toHaveCount(0);

        // #8474: the failed rows sort first, so the header's failed count is in
        // view; the running transfer's Pause and Cancel still are (#6599).
        const names = await panel.locator("[data-testid=transfer-row-name]").allTextContents();
        expect(names[0], "a failed transfer is listed first").toBe(SHORT_NAME);
        const view = await panel.locator("[data-testid=transfer-queue-list]").evaluate((list) => {
          const listBox = list.getBoundingClientRect();
          const inside = (sel: string) => {
            const el = list.querySelector<HTMLElement>(sel);
            if (!el) return false;
            const b = el.getBoundingClientRect();
            return b.height > 0 && b.top >= listBox.top - 1 && b.bottom <= listBox.bottom + 1;
          };
          const below = Array.from(list.children).filter(
            (row) => row.getBoundingClientRect().bottom > listBox.bottom + 1
          ).length;
          return {
            pause: inside("[data-testid=transfer-pause]"),
            cancel: inside("[data-testid=transfer-cancel]"),
            // #8311: by geometry, not toBeVisible(), which ignores the list's clipping.
            hint: inside("[data-testid=transfer-row-hint]"),
            scrollTop: list.scrollTop,
            below,
          };
        });
        expect.soft(view.pause, "the running transfer's Pause is in view").toBe(true);
        expect.soft(view.cancel, "the running transfer's Cancel is in view").toBe(true);
        // Rows below the fold are counted, since overlay scrollbars do not show them.
        const more = panel.locator("[data-testid=transfer-queue-more]");
        if (view.below > 0) {
          await expect(more).toHaveText(`${view.below} more below`);
        } else {
          await expect(more).toHaveCount(0);
        }
        // #8311: the long failed row's "Retry won't help" hint is on screen
        // without scrolling, at the minimum window and the default one.
        expect(view.scrollTop, "the list is not scrolled").toBe(0);
        expect(view.hint, "the long failed row's hint lies inside the list's box").toBe(true);

        const longRow = panel.locator("[data-testid=transfer-row]").filter({ hasText: LONG_NAME });
        // #10306: the failed download's folder column shows the folder on this
        // computer it could not save into, with this computer's glyph, not the
        // server folder it came from; its head and tail read as one path.
        const localFolder = LONG_REASON_LOCAL_PATH.slice(
          0,
          LONG_REASON_LOCAL_PATH.lastIndexOf("/")
        );
        const longPath = longRow.locator("[data-testid=transfer-row-path]");
        await expect(longPath.locator("[data-testid=transfer-row-local]")).toHaveCount(1);
        await expect(longPath.locator("[data-testid=transfer-row-host]")).toHaveCount(0);
        await expect(longPath).toHaveText(localFolder);
        const headCut = await longPath
          .locator(".transfer-row__path-head")
          .evaluate((head) => head.scrollWidth > head.clientWidth);
        expect(headCut, "the long local folder is cut in its middle").toBe(true);
        // The tail starts at the drawn "…" (#6405), no blank space before it.
        expect
          .soft(await page.evaluate(middleEllipsisProblems), "cut labels read as one")
          .toEqual([]);
        await longPath.hover();
        await expect(page.locator(TOOLTIP)).toContainText(`To ${LONG_REASON_LOCAL_PATH}`);
        await parkPointer(page);
        await expect(page.locator(TOOLTIP)).toHaveCount(0);
        const long = longRow.locator(REASON);
        await expect(long).not.toContainText("Retry won't help");
        // The hint stays on screen whether or not the reason is cut.
        const longHint = longRow.locator(HINT);
        await expect(longHint).toBeVisible();
        await expect(longHint).toHaveText(LONG_HINT);
        await expect(long.locator(HINT)).toHaveCount(0);
        await long.hover();
        const tooltip = page.locator(TOOLTIP);
        // A typed reason's tooltip carries the engine's words (#9130), cut or not.
        await expect(tooltip).toBeVisible();
        await expect(tooltip).toContainText(LONG_REASON_START);
        await expect(tooltip).toContainText(LONG_HINT);
        await settle(page);
        const hovered = join(SCREENS, "failed-transfers", `panel-hover--${size}--${theme}.png`);
        await page.screenshot({ path: hovered });
        await test.info().attach(`panel hover (${size}, ${theme})`, {
          path: hovered,
          contentType: "image/png",
        });
      });
    });
  }
}

/** Per row of the long queue: where its columns sit and what got cut. */
interface GridRow {
  name: string;
  barLeft: number | null;
  pctRight: number;
  statusRight: number;
  nameCut: boolean;
  pathRoom: boolean;
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`a long transfer queue at ${size}`, () => {
    test.use({ viewport });

    test("every row shares one column grid and problems come first", async ({ page }) => {
      await page.addInitScript((transfers) => {
        window.__VISUAL_SCENARIO__ = { transfers };
      }, MANY_TRANSFERS);
      await page.goto("/tests/visual/harness/index.html");
      await page.waitForFunction(() => window.__visual !== undefined);
      await page.locator("[data-testid=sidebar]").waitFor();
      await page.evaluate((t) => window.__visual.applyTheme(t), "dark");
      const panel = page.locator("[data-testid=transfer-queue]");
      await expect(panel.locator("[data-testid=transfer-row]")).toHaveCount(14);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await settle(page);

      // #8474: a paused row is not counted as active (#9405: one wording).
      const summary = page.locator("[data-testid=transfer-queue-summary]");
      await expect(summary).toContainText("2 transferring · 1 paused · 5 queued");

      const rows: GridRow[] = await panel.locator("[data-testid=transfer-row]").evaluateAll((els) =>
        els.map((row) => {
          const box = (sel: string) => row.querySelector<HTMLElement>(sel)?.getBoundingClientRect();
          const name = row.querySelector<HTMLElement>("[data-testid=transfer-row-name]")!;
          const head = name.querySelector<HTMLElement>(".ui-truncate__head");
          const path = row.querySelector<HTMLElement>("[data-testid=transfer-row-path]");
          const pathUsed = path
            ? Array.from(path.children).reduce((sum, c) => sum + c.getBoundingClientRect().width, 0)
            : 0;
          return {
            name: name.textContent ?? "",
            barLeft: box("[role=progressbar]")?.left ?? null,
            pctRight: box(".transfer-row__pct")!.right,
            statusRight: box(".transfer-row__status")!.right,
            nameCut:
              (head !== null && head.scrollWidth > head.clientWidth + 1) ||
              name.scrollWidth > name.clientWidth + 1,
            pathRoom: path !== null && path.getBoundingClientRect().width - pathUsed > 8,
          };
        })
      );
      const first = rows[0];
      for (const r of rows) {
        expect
          .soft(r.barLeft, `${r.name}: the bar starts with the others`)
          .toBeCloseTo(first.barLeft!, 0);
        expect
          .soft(r.pctRight, `${r.name}: the percent ends with the others`)
          .toBeCloseTo(first.pctRight, 0);
        expect
          .soft(r.statusRight, `${r.name}: the status ends with the others`)
          .toBeCloseTo(first.statusRight, 0);
        expect.soft(r.nameCut && r.pathRoom, `${r.name}: cut while its path has room`).toBe(false);
      }

      // #8474: the failed row is first, so it is never below "N more below".
      expect(rows[0].name).toBe("file-14-failed.bin");
      const failed = panel.locator("[data-testid=transfer-row]").first();
      await expect(failed).toBeInViewport();
      // #8961: its Retry won't help, so Retry stays in its place, unavailable;
      // Retry and Remove keep the same order on every failed row.
      const actions = await failed
        .locator(".transfer-row__actions button")
        .evaluateAll((els) => els.map((b) => b.getAttribute("data-testid")));
      // The row menu's "…" comes last (#10183).
      expect(actions).toEqual(["transfer-retry", "transfer-remove", "transfer-row-more"]);
      await expect(failed.getByTestId("transfer-retry")).toHaveAttribute("aria-disabled", "true");

      // #8474: the user's pause is neutral, not amber.
      const paused = panel
        .locator("[data-testid=transfer-row]")
        .filter({ hasText: "file-3-paused.bin" });
      await expect(paused.locator("[role=progressbar]")).toHaveClass(/ui-progress--neutral/);

      // #9599: the running queue's bulk controls sit apart from Clear finished,
      // Pause all and Resume all beside the danger Cancel all.
      const bulk = panel.getByTestId("transfer-queue-bulk");
      const bulkIds = await bulk
        .locator("button")
        .evaluateAll((els) => els.map((b) => b.getAttribute("data-testid")));
      expect(bulkIds).toEqual(["transfer-pause-all", "transfer-resume-all", "transfer-cancel-all"]);
      await expect(bulk.getByTestId("transfer-cancel-all")).toHaveClass(/ui-btn--danger/);
      await expect(bulk.getByTestId("transfer-clear-finished")).toHaveCount(0);

      const issues = await page.evaluate(auditLayout, {
        root: "[data-testid=transfer-queue]",
        styledClasses: STYLED_CLASSES,
      });
      expect.soft(issues, "transfers panel layout").toEqual([]);
      const path = join(SCREENS, "failed-transfers", `many--${size}.png`);
      await page.screenshot({ path });
      await test.info().attach(`long queue (${size})`, { path, contentType: "image/png" });
    });

    // #10046: the panel's top edge is the shared resize handle. End (or a drag)
    // opens the list to about half the window, so more rows show, the footer's
    // count follows, and the terminal keeps the other half.
    test("the panel's top edge sizes the list up to about half the window", async ({ page }) => {
      await page.addInitScript((transfers) => {
        window.__VISUAL_SCENARIO__ = { transfers };
      }, MANY_TRANSFERS);
      await page.goto("/tests/visual/harness/index.html");
      await page.waitForFunction(() => window.__visual !== undefined);
      await page.locator("[data-testid=sidebar]").waitFor();
      await page.evaluate((t) => window.__visual.applyTheme(t), "dark");
      const panel = page.locator("[data-testid=transfer-queue]");
      await expect(panel.locator("[data-testid=transfer-row]")).toHaveCount(14);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await settle(page);

      const list = panel.getByTestId("transfer-queue-list");
      const more = panel.getByTestId("transfer-queue-more");
      const handle = panel.getByTestId("transfer-queue-resize-handle");
      await expect(handle).toHaveAttribute("role", "separator");
      await expect(handle).toHaveAttribute("aria-orientation", "horizontal");
      const handleBox = (await handle.boundingBox())!;
      const panelBox = (await panel.boundingBox())!;
      expect(handleBox.y, "the handle is the panel's top edge").toBeCloseTo(panelBox.y, -1);
      const before = (await list.boundingBox())!.height;
      const moreBefore = Number((await more.textContent())?.match(/\d+/)?.[0] ?? 0);

      await handle.focus();
      await page.keyboard.press("End");
      await settle(page);
      const after = (await list.boundingBox())!.height;
      expect(after, "End grows the list").toBeGreaterThan(before + 40);
      const moreAfter = Number((await more.textContent())?.match(/\d+/)?.[0] ?? 0);
      expect(moreAfter, "fewer rows are below the fold").toBeLessThan(moreBefore);
      const grown = (await panel.boundingBox())!;
      expect(grown.height, "the panel takes at most half the window").toBeLessThanOrEqual(
        viewport.height / 2 + 2
      );
      // The lit bar shows the focused handle.
      const lit = await handle.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(lit).not.toBe("rgba(0, 0, 0, 0)");

      const issues = await page.evaluate(auditLayout, {
        root: "[data-testid=transfer-queue]",
        styledClasses: STYLED_CLASSES,
      });
      expect.soft(issues, "resized transfers panel layout").toEqual([]);
      const path = join(SCREENS, "failed-transfers", `many-max--${size}.png`);
      await page.screenshot({ path });
      await test.info().attach(`long queue at its largest (${size})`, {
        path,
        contentType: "image/png",
      });

      // A drag down stops at the default height; a double-click opens it again.
      const box = (await handle.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, viewport.height - 5, { steps: 4 });
      await page.mouse.up();
      await settle(page);
      expect((await list.boundingBox())!.height).toBeCloseTo(before, -1);
      await handle.dblclick();
      await settle(page);
      expect((await list.boundingBox())!.height).toBeCloseTo(after, -1);
    });
  });
}

/** The open row menu's entries: item texts, and "---" for a separator. */
async function menuEntries(page: Page): Promise<string[]> {
  return page
    .locator('[role="menu"]')
    .last()
    .locator('[role="menuitem"], [role="separator"]')
    .evaluateAll((els) =>
      els.map((el) =>
        el.getAttribute("role") === "separator"
          ? "---"
          : (el.querySelector(".ui-menu__label")?.textContent ?? el.textContent ?? "").trim()
      )
    );
}

/** The open menu lies inside the window. */
async function expectMenuOnScreen(page: Page, what: string): Promise<void> {
  const box = (await page.locator('[role="menu"]').last().boundingBox())!;
  const vp = page.viewportSize()!;
  expect.soft(box.x >= 0 && box.x + box.width <= vp.width, `${what}: on screen across`).toBe(true);
  expect.soft(box.y >= 0 && box.y + box.height <= vp.height, `${what}: on screen down`).toBe(true);
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`transfer row menu at ${size} (#10183)`, () => {
    test.use({ viewport });

    test("a finished upload's and a failure's row menu", async ({ page }) => {
      await page.addInitScript((transfers) => {
        window.__VISUAL_SCENARIO__ = { transfers };
      }, MANY_TRANSFERS);
      await page.goto("/tests/visual/harness/index.html");
      await page.waitForFunction(() => window.__visual !== undefined);
      await page.locator("[data-testid=sidebar]").waitFor();
      await page.evaluate((t) => window.__visual.applyTheme(t), "dark");
      const panel = page.locator("[data-testid=transfer-queue]");
      await expect(panel.locator("[data-testid=transfer-row]")).toHaveCount(14);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const list = panel.getByTestId("transfer-queue-list");
      // A terminal tab owns the transfers' session (its content only, no
      // panel: nothing renders it), so a finished upload can be revealed.
      await page.evaluate(() => {
        const store = window.__visual.store;
        const { tabContent } = store.getState() as unknown as {
          tabContent: Record<string, object>;
        };
        const owner = { id: "visual-owner", title: "web-01", sessionId: "visual-sftp-1" };
        store.setState({
          tabContent: { ...tabContent, [owner.id]: { ...owner, contentType: "terminal" } },
        });
      });

      // A finished upload: right-click its row.
      const upload = panel
        .locator("[data-testid=transfer-row]")
        .filter({ hasText: "file-10-completed.bin" });
      await upload.scrollIntoViewIfNeeded();
      await upload.click({ button: "right", position: { x: 40, y: 10 } });
      await expect(page.getByTestId("transfer-row-menu")).toBeVisible();
      const uploadEntries = await menuEntries(page);
      expect(uploadEntries[0]).toBe("Reveal in file browser");
      expect(uploadEntries).toContain("Copy destination path");
      expect(uploadEntries[uploadEntries.length - 1]).toBe("Remove from list");
      await expectMenuOnScreen(page, "upload menu");
      await settle(page);
      const uploadShot = join(SCREENS, "failed-transfers", `row-menu-upload--${size}.png`);
      await page.screenshot({ path: uploadShot });
      await test.info().attach(`upload row menu (${size})`, {
        path: uploadShot,
        contentType: "image/png",
      });
      await page.keyboard.press("Escape");
      await expect(page.locator('[role="menu"]')).toHaveCount(0);

      // A failure: its "…", shown while the row is hovered.
      await list.evaluate((el) => el.scrollTo({ top: 0 }));
      const failed = panel.locator("[data-testid=transfer-row]").first();
      await failed.hover();
      await failed.getByTestId("transfer-row-more").click();
      await expect(page.getByTestId("transfer-row-menu-dropdown")).toBeVisible();
      const failedEntries = await menuEntries(page);
      // Retry stays, off with its reason: a permission error needs a fix first.
      expect(failedEntries[0]).toMatch(/^Retry/);
      expect(failedEntries).toContain("Copy error");
      expect(failedEntries[failedEntries.length - 1]).toBe("Remove from list");
      await expectMenuOnScreen(page, "failure menu");
      await settle(page);
      const failedShot = join(SCREENS, "failed-transfers", `row-menu-failed--${size}.png`);
      await page.screenshot({ path: failedShot });
      await test.info().attach(`failure row menu (${size})`, {
        path: failedShot,
        contentType: "image/png",
      });
      await page.keyboard.press("Escape");
      await parkPointer(page);
    });
  });
}
