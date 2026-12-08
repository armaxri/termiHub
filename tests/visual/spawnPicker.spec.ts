/**
 * #6996: the Session Picker ("Open in termiHub") names shells as Settings does,
 * marks and preselects the default shell, shows an installed engine that is
 * not running as a disabled row, and says "No spawn targets" only when it lists
 * nothing. Renders the real picker (harness/spawn-picker.html) at 800x600 in
 * dark and light, audits its layout and saves a screenshot of each state to
 * `test-results/screens/spawn-picker/`.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "spawn-picker");
const THEMES = ["dark", "light"] as const;
const STATES = ["windows", "stopped", "containers-only", "empty"] as const;
const id = (testId: string) => `[data-testid="${testId}"]`;

test.use({ viewport: { width: 800, height: 600 } });

for (const theme of THEMES) {
  for (const state of STATES) {
    test(`the session picker shows the ${state} host at 800x600 in ${theme}`, async ({ page }) => {
      await page.goto(`/tests/visual/harness/spawn-picker.html?theme=${theme}&state=${state}`);
      const dialog = page.locator(id("spawn-picker"));
      await expect(dialog).toBeVisible();
      await expect(page.locator(id("spawn-picker-loading"))).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const none = page.locator(id("spawn-picker-none"));
      const open = page.locator(id("spawn-picker-open"));
      if (state === "windows") {
        await expect(page.locator(id("spawn-picker-row-local:gitbash"))).toContainText(
          "Git Bash (default)"
        );
        await expect(page.locator(id("spawn-picker-row-local:pwsh"))).toContainText("PowerShell 7");
        await expect(page.locator(id("spawn-picker-radio-local:gitbash"))).toHaveAttribute(
          "data-state",
          "checked"
        );
        await expect(open).toBeEnabled();
      }
      if (state === "stopped" || state === "containers-only") {
        await expect(page.locator(id("spawn-picker-row-container:podman"))).toContainText(
          "Podman — not running"
        );
        await expect(page.locator(id("spawn-picker-radio-container:podman"))).toBeDisabled();
      }
      if (state === "stopped") {
        await expect(page.locator(id("spawn-picker-row-local:zsh"))).toContainText("Zsh (default)");
      }
      if (state === "empty") {
        await expect(none).toBeVisible();
        await expect(open).toBeDisabled();
      } else {
        await expect(none).toHaveCount(0);
      }

      const issues = await page.evaluate(auditLayout, {
        root: id("spawn-picker"),
        styledClasses: STYLED_CLASSES,
      });
      expect(issues, JSON.stringify(issues, null, 2)).toEqual([]);

      await page.screenshot({ path: join(DIR, `${state}-${theme}.png`) });
    });
  }
}
