/**
 * Connection editor polish from the 2026-12-07 product run (#6732), in the
 * rendered app at the usual window and a wide one:
 *
 * - A toggle row ("Save credentials") stays near its label: the switch never
 *   sits across the whole form from it.
 * - The footer's "Test" looks like a button (a border and a filled surface), not
 *   plain text.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts editorFormPolish`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { CHOICE_HELP_CONNECTIONS } from "./harness/choiceHelpIds";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const EDITOR = '.connection-editor:not([style*="display: none"])';
const id = (testId: string) => `[data-testid="${testId}"]`;

/** The widest a toggle row may be (--form-toggle-row-max-width), in CSS px. */
const TOGGLE_ROW_MAX = 360;

async function openEditor(page: Page, connectionId: string): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true, choiceHelp: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((cid) => {
    void window.__visual.store.getState().openConnectionEditorTab(cid);
  }, connectionId);
  await page.locator(EDITOR).waitFor();
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`connection editor polish at ${size}`, () => {
    test.use({ viewport });

    test("every toggle sits near its label", async ({ page }) => {
      await openEditor(page, CHOICE_HELP_CONNECTIONS.vnc);
      const rows = page.locator(`${EDITOR} .settings-form__field--inline`);
      await expect(rows.first()).toBeVisible();
      const count = await rows.count();
      for (let i = 0; i < count; i++) {
        const row = rows.nth(i);
        await row.scrollIntoViewIfNeeded();
        const label = (await row.locator(".settings-form__label").first().boundingBox())!;
        const toggle = (await row.locator('[role="switch"]').first().boundingBox())!;
        const gap = toggle.x - (label.x + label.width);
        expect(gap, `toggle ${i} is ${gap}px from its label`).toBeLessThanOrEqual(TOGGLE_ROW_MAX);
        expect((await row.boundingBox())!.width).toBeLessThanOrEqual(TOGGLE_ROW_MAX + 1);
      }
      await page.screenshot({ path: join(SCREENS, "editor-form-polish", `toggles--${size}.png`) });
    });

    test("Test looks like a button", async ({ page }) => {
      await openEditor(page, CHOICE_HELP_CONNECTIONS.vnc);
      const look = await page.locator(id("connection-editor-test")).evaluate((el) => {
        const own = getComputedStyle(el);
        const footer = getComputedStyle(el.closest(".connection-editor__actions")!);
        return {
          borderWidth: parseFloat(own.borderTopWidth),
          borderStyle: own.borderTopStyle,
          background: own.backgroundColor,
          footerBackground: footer.backgroundColor,
        };
      });
      expect(look.borderStyle).not.toBe("none");
      expect(look.borderWidth).toBeGreaterThan(0);
      expect(look.background).not.toBe("rgba(0, 0, 0, 0)");
      expect(look.background).not.toBe(look.footerBackground);
    });
  });
}
