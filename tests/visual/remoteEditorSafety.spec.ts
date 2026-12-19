/**
 * #7097: the remote file editor's safety states, rendered from the real
 * components (harness/remote-editor-safety.html) at the minimum window and the
 * usual one, in dark and light: the toolbar badge and banner while the session
 * reconnects or has ended, the save-error banner and the load-error view. The
 * layout is audited and a screenshot of each lands in
 * `test-results/screens/remote-editor-safety/`.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts remoteEditorSafety --workers=1`.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { auditLayout } from "./layoutAudit";
import { meaningTone } from "./meaningTone";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "remote-editor-safety");
const THEMES = ["dark", "light"] as const;
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const id = (testId: string) => `[data-testid="${testId}"]`;

const STATES = [
  {
    state: "reconnecting",
    shows: id("file-editor-link-banner"),
    text: ["Reconnecting…", "Your changes are kept here.", "Save a copy on this computer…"],
  },
  {
    state: "ended",
    shows: id("file-editor-link-banner"),
    text: ["Session ended", "The connection to build.example.com was lost."],
  },
  {
    state: "save-error",
    shows: id("file-editor-save-error"),
    text: [
      "Couldn't save build.example.com.conf",
      "The connection to build.example.com was lost.",
      "Retry",
      "Save a copy on this computer…",
    ],
  },
  {
    state: "load-error",
    shows: id("file-editor-error"),
    text: ["Couldn't open build.example.com.conf", "Retry", "Close tab"],
  },
] as const;

for (const viewport of WINDOWS) {
  for (const theme of THEMES) {
    for (const { state, shows, text } of STATES) {
      test(`${state} at ${viewport.width}x${viewport.height} in ${theme}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.goto(
          `/tests/visual/harness/remote-editor-safety.html?theme=${theme}&state=${state}`
        );
        const frame = page.locator(id("remote-editor-frame"));
        await expect(page.locator(shows)).toBeVisible();
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        for (const line of text) await expect(frame).toContainText(line);
        await expect(frame).not.toContainText(/Failed to|Save failed|Could not/);
        if (state === "save-error" || state === "load-error") {
          // The failure octagon is red, the banner text stays --text-primary (#8238, #5740).
          const tone = await page.evaluate(meaningTone, {
            selector: `${shows} svg[data-icon="failure"]`,
            textOf:
              state === "save-error"
                ? id("file-editor-save-error-title")
                : id("file-editor-error-title"),
          });
          expect(tone.color).toBe(tone.error);
          expect(tone.text).toBe(tone.textPrimary);
        }

        const issues = await page.evaluate(auditLayout, {
          root: id("remote-editor-frame"),
          styledClasses: STYLED_CLASSES,
        });
        expect(issues, JSON.stringify(issues, null, 2)).toEqual([]);
        const box = (await page.locator(shows).boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        await page.screenshot({
          path: join(DIR, `${state}--${viewport.width}x${viewport.height}--${theme}.png`),
        });
      });
    }
  }
}
