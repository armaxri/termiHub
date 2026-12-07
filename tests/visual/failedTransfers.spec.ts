/**
 * Failed Transfers rows (#6543, after #6522): why a transfer failed, under its
 * name, in `--color-error` at `--font-size-xs`.
 *
 * - In a gallery (harness/failed-transfers.html) of the real row, wide at two
 *   widths and compact, in every built-in theme: a short reason fits and is
 *   no tab stop; a long permanent reason is cut at two lines, becomes a tab
 *   stop, and opens a tooltip with the whole text on focus. Its "Retry won't
 *   help" hint is its own line under the reason (#6553), never cut, and stays
 *   visible however the reason is cut. No row is wider than its list.
 * - In the rendered app at the minimum window and the usual one, in dark and
 *   light: the docked Transfers panel with the same rows, the hint visible
 *   under the long reason, and the long reason's tooltip on hover. The running
 *   transfer is listed first, so its Pause and Cancel stay inside the capped
 *   list (#6599); rows below the fold are counted in the footer.
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { FAILED_TRANSFERS, LONG_REASON_ID } from "./harness/failedTransfers";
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
const THEMES = ["dark", "light", "solarized-dark", "solarized-light"] as const;
const REASON = "[data-testid=transfer-row-reason]";
const HINT = "[data-testid=transfer-row-hint]";
const LONG_REASON_START = "Permission denied (os error 13)";
const LONG_HINT = "Retry won't help until the permissions allow it.";
const TOOLTIP = ".ui-tooltip__content";
const LONG_NAME = (FAILED_TRANSFERS[LONG_REASON_ID] as { name: string }).name;
const ACTIVE_NAME = (FAILED_TRANSFERS["visual-transfer-active"] as { name: string }).name;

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
              const list = root.querySelector<HTMLElement>(
                ".transfer-queue, .transfer-view__transfers"
              )!;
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
          // A tab stop exactly when cut, so the tooltip is reachable by keyboard.
          expect.soft(r.tabStop, `${where}: a tab stop only when cut`).toBe(r.cut);
        }
        const short = reports.find((r) => r.name === "deploy.tar.gz")!;
        expect.soft(short.cut, `${theme} / ${cell}: the short reason fits`).toBe(false);
        expect.soft(short.text).toBe("Connection reset by peer.");
        // A transient cause: Retry may help, so no hint.
        expect.soft(short.hint, `${theme} / ${cell}: the short reason has no hint`).toBeNull();
        const long = reports.find((r) => r.name === LONG_NAME)!;
        // The reason is the error alone; the hint is its own element (#6553).
        expect.soft(long.text).toContain(LONG_REASON_START);
        expect
          .soft(long.text, `${theme} / ${cell}: the hint is not in the reason`)
          .not.toContain("Retry won't help");
        // At the default window the panel is wide enough to show it whole.
        expect.soft(long.cut, `${theme} / ${cell}: the long reason is cut`).toBe(cell !== "wide");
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
        await expect(page.locator("[data-testid=transfer-queue-summary]")).toContainText(
          "2 failed"
        );
        const issues = await page.evaluate(auditLayout, {
          root: "[data-testid=transfer-queue]",
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues, "transfers panel layout").toEqual([]);
        // Park the pointer on the empty main area. Not the top-left corner: that is the
        // Connections button, whose tooltip opens when the run is slow and then stays
        // open over the hover below (Playwright moves once, so Radix's grace area never
        // closes it), and the reason's own tooltip never shows.
        await page.mouse.move(viewport.width - 2, viewport.height / 2);
        await expect(page.locator(TOOLTIP)).toHaveCount(0);
        await settle(page);
        const path = join(SCREENS, "failed-transfers", `panel--${size}--${theme}.png`);
        await page.screenshot({ path });
        await test.info().attach(`panel (${size}, ${theme})`, { path, contentType: "image/png" });

        // #6599: the running transfer sorts first, so the failed rows never push
        // it, or its Pause and Cancel, out of the capped list.
        const names = await panel.locator("[data-testid=transfer-row-name]").allTextContents();
        expect(names[0], "the running transfer is listed first").toBe(ACTIVE_NAME);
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
        if (viewport.width < 1000) {
          expect(view.below, "the long failed row is below the fold at 800x600").toBeGreaterThan(0);
        }

        const longRow = panel.locator("[data-testid=transfer-row]").filter({ hasText: LONG_NAME });
        const long = longRow.locator(REASON);
        await expect(long).not.toContainText("Retry won't help");
        // The hint stays on screen whether or not the reason is cut.
        const longHint = longRow.locator(HINT);
        await expect(longHint).toBeVisible();
        await expect(longHint).toHaveText(LONG_HINT);
        await expect(long.locator(HINT)).toHaveCount(0);
        const cut = await long.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
        // Cut at the minimum window; whole at the default one (the gallery checks both).
        expect(cut, "the long reason is cut only at the minimum window").toBe(
          viewport.width < 1000
        );
        await long.hover();
        const tooltip = page.locator(TOOLTIP);
        if (cut) {
          await expect(tooltip).toBeVisible();
          await expect(tooltip).toContainText(LONG_REASON_START);
          await expect(tooltip).toContainText(LONG_HINT);
        } else {
          // A reason that fits says it all in place; no tooltip repeats it.
          await page.waitForTimeout(800);
          await expect(tooltip).toHaveCount(0);
        }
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
