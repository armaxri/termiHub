/**
 * #7018: the crash screens, rendered from a child that really throws
 * (harness/crash-screens.html) at 800x600 in dark and light. Each names what
 * crashed, keeps the stack behind "Show technical details", and offers its way
 * back plus Copy error details, Report a problem and Export diagnostics. The
 * layout is audited and a screenshot of each is saved to
 * `test-results/screens/crash-screens/`.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "crash-screens");
const THEMES = ["dark", "light"] as const;
const id = (testId: string) => `[data-testid="${testId}"]`;

const KINDS = [
  {
    kind: "root",
    testId: "root-crash",
    title: "termiHub's window crashed",
    action: "Reload window",
    // Reload is the counter-clockwise arrow; Retry is the refresh glyph.
    glyph: "lucide-rotate-ccw",
  },
  {
    kind: "panel",
    testId: "panel-error-boundary",
    title: "The panel with ‘prod-db’ crashed",
    action: "Retry",
    glyph: "lucide-refresh-cw",
  },
] as const;

test.use({ viewport: { width: 800, height: 600 } });

for (const theme of THEMES) {
  for (const { kind, testId, title, action, glyph } of KINDS) {
    test(`the ${kind} crash screen fits at 800x600 in ${theme}`, async ({ page }) => {
      await page.goto(`/tests/visual/harness/crash-screens.html?theme=${theme}&kind=${kind}`);
      const screen = page.locator(id(testId));
      await expect(screen).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      await expect(screen).toContainText(title);
      await expect(page.locator(id(`${testId}-action`))).toHaveText(action);
      await expect(page.locator(`${id(`${testId}-action`)} svg.${glyph}`)).toHaveCount(1);
      for (const suffix of ["copy", "report", "export"]) {
        await expect(page.locator(id(`${testId}-${suffix}`))).toBeVisible();
      }
      // One glyph per action (#8573): the same as the viewer, Settings and the menu.
      await expect(page.locator(`${id(`${testId}-report`)} svg.lucide-bug`)).toHaveCount(1);
      await expect(page.locator(`${id(`${testId}-export`)} svg.lucide-file-archive`)).toHaveCount(
        1
      );
      // The stack is behind the disclosure, not dumped first.
      await expect(page.getByText("TerminalToolbar.tsx:142:31")).toBeHidden();
      if (kind === "panel") await expect(page.locator(id("healthy-panel"))).toBeVisible();

      const issues = await page.evaluate(auditLayout, {
        root: id(testId),
        styledClasses: STYLED_CLASSES,
      });
      expect(issues, JSON.stringify(issues, null, 2)).toEqual([]);
      await page.screenshot({ path: join(DIR, `${kind}-${theme}.png`) });

      await page
        .locator(id(`${testId}-details`))
        .locator("summary")
        .click();
      await expect(page.getByText("TerminalToolbar.tsx:142:31")).toBeVisible();
      await page.screenshot({ path: join(DIR, `${kind}-${theme}-details.png`) });
    });
  }
}
