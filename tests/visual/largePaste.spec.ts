/**
 * #6748: the paste confirmation names the line count and the terminal, shows a
 * short preview and offers Paste, Paste as one line and Cancel. #8365: every kind
 * asks one question, keeps the name whole and says why a choice is off. Renders the real
 * dialog (harness/large-paste.html) at 800x600 in dark and light, audits its
 * layout, checks that a long preview line wraps with its end in view (#8498) and
 * saves a screenshot of each to `test-results/screens/large-paste/`.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "large-paste");
const THEMES = ["dark", "light"] as const;
const KINDS = ["multi-line", "large", "broadcast"] as const;
const id = (testId: string) => `[data-testid="${testId}"]`;

test.use({ viewport: { width: 800, height: 600 } });

for (const theme of THEMES) {
  for (const kind of KINDS) {
    test(`the ${kind} paste confirmation fits at 800x600 in ${theme}`, async ({ page }) => {
      await page.goto(`/tests/visual/harness/large-paste.html?theme=${theme}&kind=${kind}`);
      const dialog = page.locator(id("large-paste-dialog"));
      await expect(dialog).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      if (kind === "multi-line") {
        await expect(dialog).toContainText("Paste 11 lines into router-1?");
        await expect(page.locator(id("large-paste-more"))).toHaveText("…and 6 lines more");
        await expect(page.locator(id("large-paste-dont-ask-again"))).toBeVisible();
      }
      await expect(page.locator(id("large-paste-preview"))).toBeVisible();
      // Cancel is the safe default.
      await expect(page.locator(id("large-paste-cancel"))).toBeFocused();
      await expect(page.locator(id("large-paste-one-line"))).toBeVisible();
      if (kind === "large") {
        // #8365: one question pattern for every kind, the name kept whole, and
        // the disabled choice says why.
        await expect(dialog).toContainText("Paste 1,320 lines into router-1?");
        await expect(dialog).not.toContainText("Are you sure");
        await expect(page.locator(id("large-paste-title-icon"))).toBeVisible();
        await expect(page.locator(id("large-paste-one-line"))).toBeDisabled();
        await expect(page.locator(id("large-paste-one-line-reason"))).toBeVisible();
        await expect(page.locator(id("large-paste-one-line-reason"))).toContainText(
          "Paste as one line is off"
        );
      }
      if (kind !== "broadcast") {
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

      const issues = await page.evaluate(auditLayout, {
        root: id("large-paste-dialog"),
        styledClasses: STYLED_CLASSES,
      });
      expect(issues, JSON.stringify(issues, null, 2)).toEqual([]);

      await page.screenshot({ path: join(DIR, `${kind}-${theme}.png`) });
    });
  }
}
