/**
 * The close decision a restart termiHub starts asks first (#8569): "Restart to
 * update" and "Restore and restart" with a running program, an idle shell, a
 * background session and two unsaved editors, at the minimum window and the
 * usual one, in dark and light. The dialog is the quit's dialog, worded for the
 * restart: its title, its red button naming what ends and what is discarded,
 * "Save all and restart" and Cancel, all on one row (#9148, #9151). The shots land in `test-results/screens/restart-guard/`, with
 * `index.json` beside them.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts restartGuard --workers=1`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { AppRestartReason, WindowCloseRequest } from "@/types/window";

import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "restart-guard");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;
const ROOT = id("close-window-decision-dialog");

const CASES: ReadonlyArray<{
  name: string;
  reason: AppRestartReason;
  title: string;
  end: string;
  situation: string;
}> = [
  {
    name: "restart-to-update",
    reason: "restartToUpdate",
    title: "Restart termiHub to update?",
    end: "Restart, end 2 sessions and discard 2 editors",
    situation:
      "An update is downloaded and the user clicks Restart to update while a build runs in a local shell and two editors hold unsaved changes: what would the restart end?",
  },
  {
    name: "restore-and-restart",
    reason: "restoreAndRestart",
    title: "Restore and restart termiHub?",
    end: "Restart, end 2 sessions and discard 2 editors",
    situation:
      "The user restores a backup, which restarts termiHub, while a build runs in a local shell and two editors hold unsaved changes: what would the restart end?",
  },
];

/** One running program, one idle prompt, one background session, two unsaved editors. */
function request(reason: AppRestartReason): WindowCloseRequest {
  return {
    mode: reason,
    sessions: [
      {
        tabId: "t1",
        sessionId: "s1",
        title: "build",
        connectionType: "local",
        contentType: "terminal",
        outcome: "terminate",
        activity: { state: "running", program: "make" },
      },
      {
        tabId: "t2",
        sessionId: "s2",
        title: "zsh",
        connectionType: "local",
        contentType: "terminal",
        outcome: "terminate",
        activity: { state: "idle" },
      },
      {
        tabId: "t3",
        sessionId: "s3",
        title: "prod.example.com",
        connectionType: "ssh",
        contentType: "terminal",
        outcome: "detach",
      },
    ],
    otherWindows: [],
    dirtyEditors: [
      { tabId: "e1", title: "deploy.yaml", movable: true },
      { tabId: "e2", title: "nginx.conf", movable: true },
    ],
  };
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      CASES.map((c) => ({
        name: c.name,
        situation: c.situation,
        screenshots: WINDOWS.flatMap((w) =>
          THEMES.map((theme) => `${c.name}--${w.width}x${w.height}--${theme}.png`)
        ),
      })),
      null,
      2
    )}\n`
  );
});

async function boot(page: Page, theme: string, reason: AppRestartReason): Promise<void> {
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
    ({ t, pending }) => {
      window.__visual.applyTheme(t);
      window.__visual.store.setState({ pendingWindowClose: pending } as never);
    },
    { t: theme, pending: request(reason) }
  );
  await page.locator(ROOT).waitFor();
}

for (const viewport of WINDOWS) {
  for (const theme of THEMES) {
    test.describe(`restart guard ${viewport.width}x${viewport.height} ${theme}`, () => {
      test.use({ viewport, timezoneId: "UTC", locale: "en-US" });

      for (const c of CASES) {
        test(c.name, async ({ page }) => {
          await boot(page, theme, c.reason);
          const dialog = page.locator(ROOT);

          await expect(dialog).toContainText(c.title);
          await expect(page.locator(id("close-window-decision-end"))).toHaveText(c.end);
          await expect(page.locator(id("close-window-decision-cancel"))).toHaveText("Cancel");
          // One lead sentence; the shared rows say what ends (#9151).
          await expect(page.locator(id("close-window-decision-lead"))).toHaveText(
            "Restarting loses what's marked below."
          );
          // Every window is going, so moving tabs is not offered.
          await expect(page.locator(id("close-window-decision-move"))).toHaveCount(0);
          // Cancel, the red restart and Save all and restart share one row (#9151).
          const buttons = ["cancel", "end", "save-all"].map((b) =>
            page.locator(id(`close-window-decision-${b}`))
          );
          const tops = await Promise.all(buttons.map(async (b) => (await b.boundingBox())!.y));
          for (const top of tops) expect(Math.abs(top - tops[0])).toBeLessThanOrEqual(1);

          await page.locator(id("close-window-decision-end")).focus();
          await parkPointer(page);
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
              )
          );
          const path = join(DIR, `${c.name}--${viewport.width}x${viewport.height}--${theme}.png`);
          await page.screenshot({ path });
          await test.info().attach(c.name, { path, contentType: "image/png" });

          const issues = await page.evaluate(auditLayout, {
            root: ROOT,
            styledClasses: STYLED_CLASSES,
          });
          expect.soft(issues).toEqual([]);
          const box = (await dialog.boundingBox())!;
          expect.soft(box.x).toBeGreaterThanOrEqual(0);
          expect.soft(box.x + box.width).toBeLessThanOrEqual(viewport.width);
          expect.soft(box.y + box.height).toBeLessThanOrEqual(viewport.height);
        });
      }
    });
  }
}
