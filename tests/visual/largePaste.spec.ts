/**
 * #6748: the paste confirmation names the line count and the terminal, shows a
 * short preview and offers Paste, Paste as one line and Cancel. Renders the real
 * dialog (harness/large-paste.html) at 800x600 in dark and light, audits its
 * layout and saves a screenshot of each to `test-results/screens/large-paste/`.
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
      if (kind === "large") await expect(page.locator(id("large-paste-one-line"))).toBeDisabled();

      const issues = await page.evaluate(auditLayout, {
        root: id("large-paste-dialog"),
        styledClasses: STYLED_CLASSES,
      });
      expect(issues, JSON.stringify(issues, null, 2)).toEqual([]);

      await page.screenshot({ path: join(DIR, `${kind}-${theme}.png`) });
    });
  }
}
