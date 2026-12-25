/**
 * #7097: the remote file editor's safety states, rendered from the real
 * components (harness/remote-editor-safety.html) at the minimum window and the
 * usual one, in dark and light: the toolbar badge and banner while the session
 * reconnects or has ended, the save-error banner, the load-error view, the
 * external-change banners (#8663): changed on the server, deleted or moved, and
 * a reload that failed, and the binary-file pane (#8661). The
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
const PATH = "/etc/nginx/sites-available/build.example.com.conf";

const STATES = [
  {
    state: "reconnecting",
    shows: id("file-editor-link-banner"),
    text: ["Reconnecting…", "Your changes are kept here.", "Save a copy on this computer…"],
  },
  {
    state: "ended",
    shows: id("file-editor-link-banner"),
    text: ["Session ended", "The connection to build.example.com was lost.", "Reconnect"],
  },
  {
    state: "save-error",
    shows: id("file-editor-save-error"),
    // A lost link offers the same Reconnect and retry as a failed open (#8391).
    text: [
      "Couldn't save build.example.com.conf",
      "The connection to build.example.com was lost.",
      "Reconnect and retry",
      "Save a copy on this computer…",
    ],
  },
  {
    state: "conflict",
    shows: id("file-editor-disk-changed-banner"),
    // Named by where it changed, one dismiss, and a Compare (#8663).
    text: [
      "This file changed on build.example.com",
      "Compare",
      "Reload from build.example.com",
      "Keep my changes",
    ],
  },
  {
    state: "gone",
    shows: id("file-editor-gone-banner"),
    text: [
      "build.example.com.conf was deleted or moved on build.example.com",
      "Save to recreate it",
      "Save a copy…",
      "Close tab",
    ],
  },
  {
    state: "reload-error",
    shows: id("file-editor-save-error"),
    text: ["Couldn't reload build.example.com.conf", "you don't have read access", "Retry"],
  },
  {
    state: "load-error",
    shows: id("file-editor-error"),
    // A lost link offers Reconnect, not a Retry that fails again (#8314).
    text: ["Couldn't open build.example.com.conf", "Reconnect and retry", "Close tab"],
  },
  {
    state: "load-permission",
    shows: id("file-editor-error"),
    // Read access for an open, and Retry is no help (#8313).
    text: [
      "Couldn't open build.example.com.conf",
      "you don't have read access",
      "Retry won't help until the permissions allow it.",
      "Close tab",
    ],
  },
  {
    state: "binary-remote",
    shows: id("file-editor-binary"),
    // A binary file is never editable text: Download and Close tab, no Retry (#8661).
    text: ["release-2026.12.tar.gz is a binary file", "Download", "Close tab"],
  },
  {
    state: "binary-local",
    shows: id("file-editor-binary"),
    text: ["release-2026.12.tar.gz is a binary file", "Show in folder", "Close tab"],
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
        if (state === "load-permission") {
          // Close tab, not Retry, is the primary action of a permanent failure.
          await expect(page.locator(id("file-editor-error-close"))).toHaveClass(/primary/);
          await expect(page.locator(id("file-editor-error-retry"))).not.toHaveClass(/primary/);
        }
        if (state === "binary-remote" || state === "binary-local") {
          // One primary way to the system, Close tab secondary, and nothing to retry.
          const primary = state === "binary-remote" ? "download" : "show-folder";
          await expect(page.locator(id(`file-editor-binary-${primary}`))).toHaveClass(/primary/);
          await expect(page.locator(id("file-editor-binary-close"))).not.toHaveClass(/primary/);
          await expect(page.locator(id("file-editor-error-retry"))).toHaveCount(0);
        }
        if (state === "save-error") {
          // Reconnect and retry replaces a Retry over the dead link (#8391).
          await expect(page.locator(id("file-editor-save-error-reconnect"))).toHaveClass(/primary/);
          await expect(page.locator(id("file-editor-save-error-retry"))).toHaveCount(0);
        }
        if (state === "reconnecting" || state === "ended") {
          // The path reads as it is: leading "/" first, file name last (#8309).
          const path = page.locator(id("file-editor-filepath"));
          const shown = (await path.innerText()).trim();
          expect(shown.startsWith("/etc/")).toBe(true);
          expect(shown.endsWith("build.example.com.conf")).toBe(true);
          await expect(path).toHaveAttribute("title", PATH);
          const style = await path.evaluate((el) => getComputedStyle(el).direction);
          expect(style).toBe("ltr");
        }
        if (state === "save-error" || state === "load-error" || state === "load-permission") {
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
