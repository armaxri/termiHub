/**
 * #10115: the file editor's dialogs, rendered from the real components
 * (harness/editor-dialogs.html) at the minimum window and the usual one, in
 * dark and light: the save guards (changed on the server, deleted or moved),
 * Compare, Save a copy (on the server or this computer) and its question when
 * the copy's name is taken (#10303), Save with sudo (first
 * try and a rejected password) and the file's Unsaved changes (and the same
 * while Save is off). The layout is audited and a screenshot of each lands in
 * `test-results/screens/editor-dialogs/`.
 *
 * The terminal's OpenSavedFileDialog is not shot here: it is being retired
 * (#10114).
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts editorDialogs --workers=1`.
 */

import { join } from "node:path";

import { expect, test } from "./visualTest";

import { auditLayout } from "./layoutAudit";
import { parkPointer } from "./parkPointer";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "editor-dialogs");
const THEMES = ["dark", "light"] as const;
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const id = (testId: string) => `[data-testid="${testId}"]`;

const STATES = [
  {
    state: "save-guard-conflict",
    dialog: id("file-editor-conflict-save-dialog"),
    text: ["build.example.com.conf changed on build.example.com", "Overwrite", "Compare"],
  },
  {
    state: "save-guard-gone",
    dialog: id("file-editor-gone-save-dialog"),
    text: ["Re-create build.example.com.conf?", "Re-create"],
  },
  {
    state: "compare",
    dialog: id("file-editor-compare-dialog"),
    text: ["Compare build.example.com.conf", "Close"],
  },
  {
    state: "save-copy",
    dialog: id("save-copy-dialog"),
    text: ["Save a copy"],
  },
  {
    state: "save-copy-conflict",
    dialog: id("file-move-conflict-dialog"),
    text: [
      "Save a copy and replace?",
      "\u201cbuild.example.com.conf\u201d already exists in \u201csites-available\u201d",
      "keep both as \u201cbuild.example.com (1).conf\u201d",
      "Keep both",
      "Save a copy and replace",
    ],
  },
  {
    state: "sudo-prompt",
    dialog: id("sudo-prompt-dialog"),
    text: ["Save with sudo", "/etc/nginx/sites-available/build.example.com.conf"],
  },
  {
    state: "sudo-rejected",
    dialog: id("sudo-prompt-dialog"),
    text: ["Save with sudo", "Incorrect password. Attempt 2 of 3."],
  },
  {
    state: "unsaved",
    dialog: id("unsaved-changes-dialog"),
    text: ["Unsaved changes", "build.example.com.conf", "Keep editing", "Save and close"],
  },
  {
    state: "unsaved-blocked",
    dialog: id("unsaved-changes-dialog"),
    text: ["Unsaved changes", "Reconnect first, or save a copy on this computer."],
  },
] as const;

for (const viewport of WINDOWS) {
  for (const theme of THEMES) {
    for (const { state, dialog, text } of STATES) {
      test(`${state} at ${viewport.width}x${viewport.height} in ${theme}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.goto(`/tests/visual/harness/editor-dialogs.html?theme=${theme}&state=${state}`);
        const shown = page.locator(dialog);
        await expect(shown).toBeVisible();
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        for (const line of text) await expect(shown).toContainText(line);
        if (state === "compare") {
          // Both sides of the diff are drawn, not an empty frame.
          await expect(shown.locator(".monaco-diff-editor")).toBeVisible();
          await expect(shown.locator(".view-line").first()).toBeVisible();
          // The headers and wording match the layout Monaco draws (#10120):
          // one inline column at the minimum window, two side by side above.
          const labels = shown.locator(".file-editor__compare-labels > span");
          if (viewport.width < 1000) {
            await expect(shown.locator(".monaco-diff-editor.side-by-side")).toHaveCount(0);
            await expect(labels).toHaveCount(1);
            await expect(shown).toContainText("Removed lines are the version on build.example.com");
            await expect(shown).not.toContainText(/on the (left|right)/);
          } else {
            await expect(shown.locator(".monaco-diff-editor.side-by-side")).toHaveCount(1);
            await expect(labels).toHaveCount(2);
            await expect(shown).toContainText("on build.example.com on the left");
          }
        }
        if (state === "save-copy") {
          // A remote file's copy can go to the server or to this computer.
          await expect(page.locator(id("save-copy-dest-remote"))).toBeVisible();
          await expect(page.locator(id("save-copy-dest-local"))).toBeVisible();
        }
        if (state === "save-copy-conflict") {
          // The shared question's folder line and both copies' details.
          await expect(page.locator(id("file-move-conflict-path"))).toBeVisible();
          await expect(page.locator(id("file-conflict-existing"))).toBeVisible();
          await expect(page.locator(id("file-conflict-incoming"))).toBeVisible();
        }
        if (state === "unsaved-blocked") {
          await expect(page.locator(id("unsaved-changes-save-and-close"))).toHaveAttribute(
            "aria-disabled",
            "true"
          );
        }
        await parkPointer(page);

        const issues = await page.evaluate(auditLayout, {
          root: dialog,
          styledClasses: STYLED_CLASSES,
        });
        expect(issues, JSON.stringify(issues, null, 2)).toEqual([]);
        const box = (await shown.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        await page.screenshot({
          path: join(DIR, `${state}--${viewport.width}x${viewport.height}--${theme}.png`),
        });
      });
    }
  }
}
