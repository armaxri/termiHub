/**
 * Output ▸ Save to file… in the rendered app (#10114), at the minimum window
 * and the usual one: a save confirms with the same toast as a stopped session
 * log (the file's name and path, Open, and the file-manager action as the
 * link), never a modal, and a write that fails says why and offers Retry.
 *
 * The native Save dialog and the file write are answered by the mock backend
 * through the scenario's `answers`. Screenshots land in the usual screens/
 * folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import { auditLayout } from "./layoutAudit";
import { parkPointer } from "./parkPointer";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

const STYLED_CLASSES = styledPrimitiveClasses();
const id = (testId: string) => `[data-testid="${testId}"]`;
const SAVED_PATH = "/home/visual/Documents/web-output.txt";

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Open the app with one connected terminal that has printed something. */
async function boot(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true, terminal: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  if ((await page.locator(".xterm").count()) === 0) {
    await page.locator(id("terminal-view-new-terminal")).click();
  }
  await page.locator(".xterm").first().waitFor();
  // The mock shell prints nothing; give the terminal output to save.
  await page.evaluate(async () => {
    type Writable = { write(data: string, done: () => void): void };
    const host = Array.from(document.querySelectorAll<HTMLElement>("div")).find(
      (el) => (el as HTMLElement & { _xtermInstance?: Writable })._xtermInstance
    ) as (HTMLElement & { _xtermInstance: Writable }) | undefined;
    if (!host) throw new Error("terminal not mounted");
    await new Promise<void>((done) =>
      host._xtermInstance.write("$ uptime\r\n up 3 days\r\n", done)
    );
  });
}

/** Answer the Save dialog with {@link SAVED_PATH}; `writeError` fails the write. */
async function answerSave(page: Page, writeError?: string): Promise<void> {
  await page.evaluate(
    ({ path, error }) => {
      const scenario = window.__VISUAL_SCENARIO__!;
      const answers: Record<string, unknown> = { ...scenario.answers };
      answers["plugin:dialog|save"] = path;
      if (error) {
        // Reading the answer throws, so the mocked command rejects with it.
        Object.defineProperty(answers, "plugin:fs|write_text_file", {
          enumerable: true,
          get() {
            throw new Error(error);
          },
        });
      } else {
        answers["plugin:fs|write_text_file"] = null;
      }
      scenario.answers = answers;
    },
    { path: SAVED_PATH, error: writeError }
  );
}

/** Choose Output ▸ Save to file… in the active terminal tab's menu. */
async function saveFromTabMenu(page: Page): Promise<void> {
  await page.locator("[role=tab][aria-selected=true]").first().click({ button: "right" });
  await page.locator(id("tab-context-output")).click();
  await page.locator(id("tab-context-save")).click();
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`save terminal output at ${size}`, () => {
    test.use({ viewport });

    async function check(page: Page, name: string, root: string): Promise<void> {
      await parkPointer(page);
      await settle(page);
      const path = join(SCREENS, "save-terminal-output", `${name}-${size}.png`);
      await page.screenshot({ path });
      await test.info().attach(`${name} (${size})`, { path, contentType: "image/png" });
      const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
      expect.soft(issues, name).toEqual([]);
      const box = (await page.locator(root).boundingBox())!;
      expect.soft(box.x).toBeGreaterThanOrEqual(0);
      expect.soft(box.y).toBeGreaterThanOrEqual(0);
      expect.soft(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect.soft(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    }

    test("confirms a save with the saved-file toast, not a dialog", async ({ page }) => {
      await boot(page);
      await answerSave(page);
      await saveFromTabMenu(page);
      const saved = page.locator(id("terminal-output-saved"));
      await expect(saved).toBeVisible();
      await expect(saved).toContainText("Saved the terminal output “web-output.txt”");
      await expect(saved).toContainText(SAVED_PATH);
      await expect(page.locator(id("terminal-output-saved-open"))).toHaveText("Open");
      // The file-manager action is the link, as on a saved session log (#9110).
      await expect(page.locator(id("terminal-output-saved-show"))).toHaveClass(/th-toast__link/);
      await expect(page.locator("[role=dialog], [role=alertdialog]")).toHaveCount(0);
      await check(page, "saved", id("terminal-output-saved"));
    });

    test.describe("a failed write", () => {
      // The shot shows the failure toast on purpose.
      test.use({ failureToastInShots: true });

      test("says why and offers Retry", async ({ page }) => {
        await boot(page);
        await answerSave(page, "No space left on device (os error 28)");
        await saveFromTabMenu(page);
        const failed = page.locator(id("terminal-output-save-failed"));
        await expect(failed).toBeVisible();
        await expect(failed).toContainText("Couldn't save the terminal output");
        await expect(failed).toContainText("No space left on device");
        await expect(page.locator(id("terminal-output-save-retry"))).toBeVisible();
        await expect(page.locator(id("terminal-output-saved"))).toHaveCount(0);
        await check(page, "save-failed", id("terminal-output-save-failed"));
      });
    });
  });
}
