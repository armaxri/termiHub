/**
 * #6748: the paste confirmation names the line count and the terminal, shows a
 * short preview and offers Paste, Paste as one line and Cancel. #8365: every kind
 * asks one question, keeps the name whole and says why a choice is off. #9115:
 * a single-line control-character or long paste from a broadcast source names
 * every terminal it reaches and turns the confirm button danger. Renders the real
 * dialog (harness/large-paste.html) at 800x600 in dark and light, audits its
 * layout, checks that a long preview line wraps with its end in view (#8498) and
 * saves a screenshot of each to `test-results/screens/large-paste/`. #10230:
 * the preview holds every line, numbered and scrollable, and a control character
 * below line 5 is named in the message and in view when the dialog opens, at
 * 800x600 and 1280x800.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import { auditLayout } from "./layoutAudit";
import { parkPointer } from "./parkPointer";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "large-paste");
const THEMES = ["dark", "light"] as const;
const KINDS = ["multi-line", "large", "broadcast", "broadcast-control", "broadcast-large"] as const;
/** Single-line pastes: no "Paste as one line", no wrapping config preview. */
const SINGLE_LINE = new Set<string>(["broadcast-control", "broadcast-large"]);
const id = (testId: string) => `[data-testid="${testId}"]`;

test.use({ viewport: { width: 800, height: 600 } });

for (const theme of THEMES) {
  for (const kind of KINDS) {
    test(`the ${kind} paste confirmation fits at 800x600 in ${theme}`, async ({ page }) => {
      await page.goto(`/tests/visual/harness/large-paste.html?theme=${theme}&kind=${kind}`);
      const dialog = page.locator(id("large-paste-dialog"));
      await expect(dialog).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await parkPointer(page);

      if (kind === "multi-line") {
        await expect(dialog).toContainText("Paste 11 lines into router-1?");
        // #10230: all 11 lines are in the preview, the last one reachable by
        // scrolling, with no "more" note.
        await expect(page.locator(id("large-paste-preview-line"))).toHaveCount(11);
        await expect(page.locator(id("large-paste-more"))).toHaveCount(0);
        await expectLineReachable(page, 11);
        await expect(page.locator(id("large-paste-dont-ask-again"))).toBeVisible();
      }
      // Cancel is the safe default.
      await expect(page.locator(id("large-paste-cancel"))).toBeFocused();
      if (kind === "broadcast-control" || kind === "broadcast-large") {
        // #9115: the paste reaches 4 terminals, so the dialog says so and the
        // confirm button is the danger one.
        const confirm = page.locator(id("large-paste-confirm"));
        await expect(confirm).toHaveText("Paste to 4 terminals");
        await expect(confirm).toHaveClass(/ui-btn--danger/);
        await expect(dialog).not.toContainText("router-1");
        await expect(page.locator(id("large-paste-one-line"))).toHaveCount(0);
        if (kind === "broadcast-control") {
          await expect(dialog).toContainText("Paste control characters to 4 terminals?");
          await expect(page.locator(id("large-paste-preview"))).toBeVisible();
          await expect(page.locator(id("large-paste-strip-control"))).toBeVisible();
        } else {
          await expect(dialog).toContainText("Paste 6,000 characters to 4 terminals?");
          await expect(dialog).not.toContainText("multi-line");
        }
      }
      if (!SINGLE_LINE.has(kind)) {
        await expect(page.locator(id("large-paste-preview"))).toBeVisible();
        await expect(page.locator(id("large-paste-one-line"))).toBeVisible();
      }
      if (kind === "large") {
        // #8365: one question pattern for every kind, the name kept whole, and
        // the disabled choice says why.
        await expect(dialog).toContainText("Paste 1,320 lines into router-1?");
        // #10230: the preview stops at its cap and says how many lines it leaves out.
        await expect(page.locator(id("large-paste-preview-line"))).toHaveCount(500);
        await expect(page.locator(id("large-paste-more"))).toHaveText(
          "…and 820 more lines not shown"
        );
        await expect(dialog).not.toContainText("Are you sure");
        await expect(page.locator(id("large-paste-title-icon"))).toBeVisible();
        await expect(page.locator(id("large-paste-one-line"))).toBeDisabled();
        await expect(page.locator(id("large-paste-one-line-reason"))).toBeVisible();
        await expect(page.locator(id("large-paste-one-line-reason"))).toHaveText(
          "Too long to join into one line (over 5,000 characters)."
        );
      }
      await expectFooterTidy(page);
      if (kind === "multi-line" || kind === "large") {
        // The target name sits on one line: no "router-" / "1" split.
        const name = dialog.locator(".ui-confirm__name");
        await expect(name).toHaveText("router-1");
        const lineTops = await name.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
        });
        expect(lineTops).toBe(1);
      }

      // #8498: a long preview line wraps inside the box, its end in view, and
      // its continuation rows hang indented so it does not read as two lines.
      if (!SINGLE_LINE.has(kind)) await expectPreviewWraps(page);

      const issues = await page.evaluate(auditLayout, {
        root: id("large-paste-dialog"),
        styledClasses: STYLED_CLASSES,
      });
      expect(issues, JSON.stringify(issues, null, 2)).toEqual([]);

      await page.screenshot({ path: join(DIR, `${kind}-${theme}.png`) });
    });
  }
}

/**
 * #10230: a control character below line 5 (ESC on line 9, ^C on line 11) is
 * named in the message, its lines are marked in the gutter, and the preview
 * opens on line 9 while Cancel keeps the focus. Fits at 800x600 and 1280x800.
 */
for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of THEMES) {
    test(`a control character below line 5 is named and in view (${size}, ${theme})`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto(`/tests/visual/harness/large-paste.html?theme=${theme}&kind=control-low`);
      const dialog = page.locator(id("large-paste-dialog"));
      await expect(dialog).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await parkPointer(page);

      await expect(dialog).toContainText("Paste control characters into router-1?");
      await expect(dialog).toContainText("This paste holds control characters on lines 9 and 11");
      await expect(page.locator(id("large-paste-cancel"))).toBeFocused();
      await expect(page.locator(id("large-paste-preview-line"))).toHaveCount(11);
      const marked = page.locator(".large-paste__line--control");
      await expect(marked).toHaveCount(2);
      await expect(marked.nth(0)).toHaveAttribute("data-line", "9");
      await expect(marked.nth(1)).toHaveAttribute("data-line", "11");
      await expect(marked.nth(0).locator(".large-paste__control")).toHaveText("\u241b");

      // The preview opened scrolled, with line 9 and its marked ESC inside the box.
      const view = await page.locator(id("large-paste-preview")).evaluate((pre) => {
        const box = pre.getBoundingClientRect();
        const esc = pre
          .querySelector<HTMLElement>('[data-line="9"] .large-paste__control')!
          .getBoundingClientRect();
        return {
          scrolled: pre.scrollTop > 0,
          inside: esc.top >= box.top && esc.bottom <= box.bottom,
        };
      });
      expect(view.scrolled, "the preview opens scrolled down to line 9").toBe(true);
      expect(view.inside, "line 9's control character is in view").toBe(true);

      await expectFooterTidy(page);
      const issues = await page.evaluate(auditLayout, {
        root: id("large-paste-dialog"),
        styledClasses: STYLED_CLASSES,
      });
      expect(issues, JSON.stringify(issues, null, 2)).toEqual([]);

      await page.screenshot({ path: join(DIR, `control-low-${size}-${theme}.png`) });
    });
  }
}

/** Line `n` of the preview can be scrolled into the box. */
async function expectLineReachable(page: Page, n: number): Promise<void> {
  const inside = await page.locator(id("large-paste-preview")).evaluate((pre, line) => {
    pre.scrollTop = pre.scrollHeight;
    const box = pre.getBoundingClientRect();
    const row = pre.querySelector<HTMLElement>(`[data-line="${line}"]`)!.getBoundingClientRect();
    const ok = row.top >= box.top - 0.5 && row.bottom <= box.bottom + 0.5;
    pre.scrollTop = 0;
    return ok;
  }, n);
  expect(inside, `line ${n} can be scrolled into the preview`).toBe(true);
}

/**
 * #9863: the footer's note is at most two lines, on its own row, and no button
 * sits alone on a row of its own: the buttons share one row or form a column.
 */
async function expectFooterTidy(page: Page): Promise<void> {
  const foot = await page.locator(id("large-paste-dialog")).evaluate((dialog) => {
    const note = dialog.querySelector<HTMLElement>(".ui-modal__foot-note");
    // A "normal" line height has no px value: measure one line of the note's text.
    const line = note?.querySelector<HTMLElement>(".ui-modal__off-reason");
    const range = document.createRange();
    if (line) range.selectNodeContents(line);
    const lineHeight = line ? Math.max(...[...range.getClientRects()].map((r) => r.height)) : 1;
    const buttons = [...dialog.querySelectorAll<HTMLElement>(".ui-confirm__actions > button")];
    const rows = new Map<number, number>();
    for (const b of buttons) {
      const top = Math.round(b.getBoundingClientRect().top);
      rows.set(top, (rows.get(top) ?? 0) + 1);
    }
    const counts = [...rows.values()];
    return {
      noteLines: note ? Math.round(note.getBoundingClientRect().height / lineHeight) : 0,
      oneRowOrColumn: counts.length === 1 || counts.every((n) => n === 1),
    };
  });
  expect(foot.noteLines, "the footer note reads on at most two lines").toBeLessThanOrEqual(2);
  expect(foot.oneRowOrColumn, "the footer buttons share one row or one column").toBe(true);
}

/** The config preview's long line wraps inside the box and hangs indented. */
async function expectPreviewWraps(page: Page): Promise<void> {
  const wrap = await page.locator(id("large-paste-preview")).evaluate((pre) => {
    const box = pre.getBoundingClientRect();
    const line = [...pre.querySelectorAll<HTMLElement>(".large-paste__line")].find((l) =>
      l.textContent!.includes("port 7)")
    )!;
    const range = document.createRange();
    range.selectNodeContents(line);
    const rows = [...range.getClientRects()].filter((r) => r.width > 0);
    const tops = [...new Set(rows.map((r) => Math.round(r.top)))].sort((a, b) => a - b);
    const leftOf = (top: number) =>
      Math.min(...rows.filter((r) => Math.round(r.top) === top).map((r) => r.left));
    const end = rows[rows.length - 1];
    return {
      noHorizontalScroll: pre.scrollWidth <= pre.clientWidth + 1,
      endInside: end.right <= box.right + 0.5,
      rows: tops.length,
      hangs: tops.length < 2 || leftOf(tops[1]) > leftOf(tops[0]) + 4,
    };
  });
  expect(wrap.noHorizontalScroll, "the preview does not scroll sideways").toBe(true);
  expect(wrap.endInside, "the long line ends inside the preview").toBe(true);
  expect(wrap.hangs, "a wrapped row hangs indented under its line").toBe(true);
}
