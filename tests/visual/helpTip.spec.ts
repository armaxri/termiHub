/**
 * The one "?" help tip (#6902), in the rendered app at the minimum window and
 * the usual one, in dark and light: a Settings "?" and a connection-editor
 * field "?" open the same help on a click, keep it open (the Settings one used
 * to vanish under its own click), sit inside the window, and close on Escape
 * without closing what is around them.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts helpTip --workers=1`.
 * The shots land in `test-results/screens/help-tip/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them: what the user
 * wants to do in each.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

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
const DIR = join(SCREENS, "help-tip");
const PANEL = '[data-testid="settings-panel"]';
const EDITOR = '.connection-editor:not([style*="display: none"])';
const id = (testId: string) => `[data-testid="${testId}"]`;

const STATES = {
  "settings--open": "How much memory does the scrollback cost? Click its ? and read it.",
  "editor--open": "What does saving the password do? Click the ? beside it and read it.",
} as const;
type State = keyof typeof STATES;

const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: WINDOWS.flatMap((w) =>
          THEMES.map((theme) => `${name}--${w.width}x${w.height}--${theme}.png`)
        ),
      })),
      null,
      2
    )}\n`
  );
});

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  // The real connection schemas, so the editor's fields carry their help.
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true, builtinTypes: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
}

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;

  for (const theme of THEMES) {
    test.describe(`help tip at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shoot(page: Page, state: State, root: string): Promise<void> {
        await settle(page);
        const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
        expect.soft(issues, state).toEqual([]);
        const path = join(DIR, `${state}--${size}--${theme}.png`);
        await page.screenshot({ path });
        await test.info().attach(`${state} (${size}, ${theme})`, {
          path,
          contentType: "image/png",
        });
      }

      /**
       * Click `button`, then check its help opened, stays open past the moment
       * the old tooltip closed under the click, sits inside the window uncut
       * and leaves the "?" uncovered.
       */
      async function openByClick(page: Page, button: Locator, testId: string): Promise<Locator> {
        await button.scrollIntoViewIfNeeded();
        await button.click();
        const help = page.locator(id(`${testId}-content`));
        await expect(help).toBeVisible();
        await expect(button).toHaveAttribute("aria-expanded", "true");
        await expect(button).toBeFocused();
        // Wait out the open animation and any close a click could trigger.
        await page.waitForTimeout(600);
        await expect(help).toBeVisible();
        await expect
          .poll(async () => (await help.boundingBox())?.y ?? -1)
          .toBeGreaterThanOrEqual(0);
        const box = (await help.boundingBox())!;
        expect.soft(box.x, "help left").toBeGreaterThanOrEqual(0);
        expect.soft(box.x + box.width, "help right").toBeLessThanOrEqual(viewport.width);
        expect.soft(box.y + box.height, "help bottom").toBeLessThanOrEqual(viewport.height);
        const cut = await help.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
        expect.soft(cut, "help text is cut").toBe(false);
        const q = (await button.boundingBox())!;
        const covers =
          box.x < q.x + q.width &&
          q.x < box.x + box.width &&
          box.y < q.y + q.height &&
          q.y < box.y + box.height;
        expect.soft(covers, "the help covers its ?").toBe(false);
        // The help's text is announced through the polite live region.
        await expect(page.locator(id(`${testId}-announce`))).not.toHaveText("");
        return help;
      }

      test("settings--open", async ({ page }) => {
        await boot(page, theme);
        await page.evaluate(() => {
          void window.__visual.store.getState().openSettingsTab({ category: "terminal" });
        });
        await page.locator(PANEL).waitFor();
        const testId = "settings-scrollback-buffer-help";
        const button = page.locator(id(testId));
        await expect(button).toHaveAccessibleName("More about scrollback buffer");
        const help = await openByClick(page, button, testId);
        await expect(help).toContainText("MB");
        await shoot(page, "settings--open", PANEL);
        // Escape closes the help and the Settings page stays.
        await page.keyboard.press("Escape");
        await expect(help).toHaveCount(0);
        await expect(page.locator(PANEL)).toBeVisible();
        await expect(button).toBeFocused();
      });

      test("editor--open", async ({ page }) => {
        await boot(page, theme);
        await page.evaluate(() => {
          void window.__visual.store.getState().openConnectionEditorTab("Work/Build Box");
        });
        const editor = page.locator(EDITOR);
        await editor.waitFor();
        const testId = "field-savePassword-help";
        const button = editor.locator(id(testId));
        await expect(button).toHaveAccessibleName(/^More about /);
        const help = await openByClick(page, button, testId);
        await expect(help).toContainText("credential store");
        // The same help tip as in Settings: no modal covers the form.
        await expect(page.locator(".ui-modal")).toHaveCount(0);
        await shoot(page, "editor--open", EDITOR);
        await page.keyboard.press("Escape");
        await expect(help).toHaveCount(0);
        await expect(editor).toBeVisible();
      });
    });
  }
}
