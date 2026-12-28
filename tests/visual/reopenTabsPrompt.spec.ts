/**
 * The startup "Reopen your last tabs?" prompt (#7078), in the rendered app at
 * the minimum window and the usual one, in dark and light. The stored tabs mix
 * kinds (#7057): local and SSH shells that start fresh, a remote desktop, a
 * file browser, an editor and a background session on a remote agent that
 * reattaches (marked "Keeps in background", #7081), plus an unreachable serial
 * port. The shots land in
 * `test-results/screens/reopen-tabs-prompt/`, with `index.json` beside them.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts reopenTabsPrompt --workers=1`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { RestorePrompt } from "@/utils/restoreMode";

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
const DIR = join(SCREENS, "reopen-tabs-prompt");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;
const ROOT = id("session-restore-dialog");
const SITUATION =
  "termiHub starts after a quit that ended the shells: which tabs come back, and do the programs that ran in them come back too?";

const PROMPT: RestorePrompt = {
  tabCount: 7,
  tabs: [
    { title: "build shell", typeLabel: "Local", reachability: "unknown" },
    { title: "admin@prod-db.example.com", typeLabel: "SSH", reachability: "reachable" },
    { title: "Build desktop", typeLabel: "RDP", reachability: "reachable" },
    { title: "deploy@files.example.com", typeLabel: "SFTP", reachability: "reachable" },
    { title: "notes.md", typeLabel: "Editor" },
    { title: "nightly logs", typeLabel: "Agent", reachability: "reachable", reattaches: true },
    {
      title: "/dev/ttyUSB0",
      typeLabel: "Serial",
      reachability: "unreachable",
      unreachableReason: "device offline",
    },
  ],
};

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      [
        {
          name: "prompt",
          situation: SITUATION,
          screenshots: WINDOWS.flatMap((w) =>
            THEMES.map((theme) => `prompt--${w.width}x${w.height}--${theme}.png`)
          ),
        },
      ],
      null,
      2
    )}\n`
  );
});

async function boot(page: Page, theme: string): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    { populated: true }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(
    ({ t, prompt }) => {
      window.__visual.applyTheme(t);
      window.__visual.store.setState({ restorePrompt: prompt } as never);
    },
    { t: theme, prompt: PROMPT }
  );
  await page.locator(ROOT).waitFor();
}

for (const viewport of WINDOWS) {
  for (const theme of THEMES) {
    test.describe(`reopen tabs prompt ${viewport.width}x${viewport.height} ${theme}`, () => {
      test.use({ viewport, timezoneId: "UTC", locale: "en-US" });

      test("names the tabs and says what comes back fresh", async ({ page }) => {
        await boot(page, theme);
        const dialog = page.locator(ROOT);

        await expect(dialog).toContainText("Reopen your last tabs?");
        await expect(dialog).toContainText("termiHub closed with 7 tabs open:");
        await expect(dialog).not.toContainText(/previous session/i);
        await expect(page.locator(id("session-restore-note"))).toContainText(
          "programs that were running are not restarted"
        );
        await expect(page.locator(id("session-restore-note"))).toContainText(
          "Background sessions on a remote agent reattach"
        );
        // Only the background session on the agent says it reattaches (#7081).
        await expect(page.locator(id("session-restore-tab-background-5"))).toHaveText(
          "Keeps in background"
        );
        await expect(page.locator('[data-testid^="session-restore-tab-background-"]')).toHaveCount(
          1
        );
        // The unreachable serial port starts unchecked, so six are selected.
        await expect(page.locator(id("session-restore-confirm"))).toHaveText("Reopen 6 selected");
        // The export picker's select-all header, and what "Don't ask again"
        // stores after a partial pick (#8547).
        await expect(page.locator(id("session-restore-count"))).toHaveText("6 of 7 tabs selected");
        await expect(page.locator(id("session-restore-remember-hint"))).toContainText(
          "not only the ticked ones"
        );

        await page.mouse.move(viewport.width - 2, viewport.height / 2);
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            )
        );
        const path = join(DIR, `prompt--${viewport.width}x${viewport.height}--${theme}.png`);
        await page.screenshot({ path });
        await test.info().attach("prompt", { path, contentType: "image/png" });

        const issues = await page.evaluate(auditLayout, {
          root: ROOT,
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues).toEqual([]);
        const box = (await dialog.boundingBox())!;
        expect.soft(box.x).toBeGreaterThanOrEqual(0);
        expect.soft(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        expect.soft(box.y + box.height).toBeLessThanOrEqual(viewport.height);

        // The badge explains itself through the shared tooltip, reached by
        // focus, never a native title (#9804). After the shot, so it shows the
        // dialog as it opens.
        const badge = page.locator(id("session-restore-tab-background-5"));
        await expect(badge).not.toHaveAttribute("title", /.*/);
        await badge.focus();
        await expect(page.getByRole("tooltip")).toContainText(
          "It kept running, and the tab reattaches to it."
        );
      });

      // #8573: after a crash the prompt says the crash was why the tabs closed.
      test("after a crash", async ({ page }) => {
        await boot(page, theme);
        await page.evaluate(() =>
          window.__visual.startupRestore.setState({ crashedLastTime: true })
        );
        const dialog = page.locator(ROOT);
        await expect(dialog).toContainText("Reopen your tabs from before the crash?");
        await expect(dialog).toContainText("termiHub quit unexpectedly with 7 tabs open:");

        await page.mouse.move(viewport.width - 2, viewport.height / 2);
        const path = join(DIR, `after-crash--${viewport.width}x${viewport.height}--${theme}.png`);
        await page.screenshot({ path });
        await test.info().attach("after-crash", { path, contentType: "image/png" });
        const issues = await page.evaluate(auditLayout, {
          root: ROOT,
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues).toEqual([]);
      });

      // #8439: nothing ticked reads "Reopen selected", greyed, with its reason —
      // never "Reopen 0 selected"; the rows are the restored-off dialog's rows.
      test("nothing ticked", async ({ page }) => {
        await boot(page, theme);
        await expect(page.locator(`${ROOT} .ui-pick-row`)).toHaveCount(7);
        for (let i = 0; i < 6; i++) {
          await page.locator(id(`session-restore-tab-checkbox-${i}`)).click();
        }
        const confirm = page.locator(id("session-restore-confirm"));
        await expect(confirm).toHaveText("Reopen selected");
        await expect(confirm).toBeDisabled();
        await expect(page.locator(id("session-restore-confirm-reason"))).toHaveText(
          "Tick at least one tab to reopen it."
        );
        // The offline warning sits on its own line below the name, with its glyph.
        await expect(
          page.locator(id("session-restore-tab-warning-6")).locator("svg.ui-inline-status__icon")
        ).toBeVisible();

        await page.mouse.move(viewport.width - 2, viewport.height / 2);
        const path = join(
          DIR,
          `nothing-ticked--${viewport.width}x${viewport.height}--${theme}.png`
        );
        await page.screenshot({ path });
        await test.info().attach("nothing-ticked", { path, contentType: "image/png" });
        const issues = await page.evaluate(auditLayout, {
          root: ROOT,
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues).toEqual([]);
      });
    });
  }
}
