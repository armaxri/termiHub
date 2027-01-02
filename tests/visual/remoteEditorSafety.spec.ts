/**
 * #7097: the remote file editor's safety states, rendered from the real
 * components (harness/remote-editor-safety.html) at the minimum window and the
 * usual one, in dark and light: the toolbar badge and banner while the session
 * reconnects or has ended, a session lost for good (#9004), the save-error banner, the load-error view, the
 * external-change banners (#8663): changed on the server, deleted or moved, and
 * a reload that failed, and the binary-file pane (#8661), and the editor's
 * other states on the shared EmptyState card and PaneNotice (#8665): loading,
 * the large-file guard, grew too large (clean, and with unsaved edits as the
 * shared conflict, #10111), read-only (sudo and copy routes),
 * encoding, FTP, line endings, a save tried while the session ended (one
 * banner, one Reconnect and save, #10112), several notices stacked in order,
 * and the gone and changed-on-server banners while the link is down (their
 * server actions off with the toolbar Save's reason, one primary, #10302),
 * each under the editor's real toolbar (#10115). The
 * layout is audited and a screenshot of each lands in
 * `test-results/screens/remote-editor-safety/`.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts remoteEditorSafety --workers=1`.
 */

import { join } from "node:path";

import { expect, test } from "./visualTest";

import { auditLayout } from "./layoutAudit";
import { parkPointer } from "./parkPointer";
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
    state: "session-lost",
    shows: id("file-editor-link-banner"),
    // Lost for good: the new shell replaces Reconnect, the local copy stays (#9004).
    text: [
      "The session on build.example.com can't be resumed.",
      "Your changes are kept here.",
      "Start new shell",
      "Save a copy on this computer…",
    ],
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
    state: "gone-reconnecting",
    shows: id("file-editor-gone-banner"),
    text: ["was deleted or moved on build.example.com", "Save to recreate it", "Reconnecting…"],
  },
  {
    state: "conflict-ended",
    shows: id("file-editor-disk-changed-banner"),
    text: ["This file changed on build.example.com", "Compare", "Session ended"],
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
  {
    state: "loading",
    shows: id("file-editor-loading"),
    // Loading is never a dead end (#8665).
    text: ["Loading build.example.com.conf…", "Cancel", "Close tab"],
  },
  {
    state: "large-file",
    shows: id("file-editor-large-file-guard"),
    text: ["This file is large", "access.log is", "Download", "Open anyway", "Close tab"],
  },
  {
    state: "large-reload",
    shows: id("file-editor-large-reload-banner"),
    text: ["This file grew to", "on build.example.com", "Reload anyway"],
  },
  {
    state: "large-reload-dirty",
    shows: id("file-editor-disk-changed-banner"),
    // The shared conflict, with the size in its subheading (#10111).
    text: [
      "This file changed on build.example.com",
      "It is now 50.0 MB; reloading may freeze the editor.",
      "Compare",
      "Reload from build.example.com",
      "Keep my changes",
    ],
  },
  {
    state: "read-only",
    shows: id("file-editor-readonly-banner"),
    text: [
      "This file is read-only for your login on build.example.com.",
      "Use Save with sudo… or Save a copy… to keep your changes.",
    ],
  },
  {
    state: "read-only-copy",
    shows: id("file-editor-readonly-banner"),
    text: ["This connection can't save with sudo, so use Save a copy… to keep your changes."],
  },
  {
    state: "encoding",
    shows: id("file-editor-encoding-banner"),
    text: ["This file isn't UTF-8 (it reads as ISO-8859-1).", "saving can't change its bytes"],
  },
  {
    state: "ftp",
    shows: id("file-editor-ftp-note"),
    text: ["A save may be rejected.", "There is no elevated (sudo) save over FTP."],
  },
  {
    state: "line-endings",
    shows: id("file-editor-eol-banner"),
    text: ["This file mixes LF and CRLF line endings.", "every line ending as CRLF"],
  },
  {
    state: "save-pending",
    shows: id("file-editor-link-banner"),
    // A save with the link down is the link banner's, not a second banner (#10112).
    text: [
      "Session ended",
      "Couldn't save build.example.com.conf: the connection was lost.",
      "Your changes are kept here.",
      "Reconnect and save",
      "Save a copy on this computer…",
    ],
  },
  {
    state: "stacked",
    shows: id("file-editor-link-banner"),
    // Link (with the pending save), then the file's state, then one advisory (#8665, #10112).
    text: [
      "Couldn't save build.example.com.conf: the connection was lost.",
      "was deleted or moved",
      "This file is read-only",
      // The read-only notice names only what works now (#10302).
      "Save a copy on this computer to keep your changes.",
    ],
  },
] as const;

/** States drawn in place of the editor, with no toolbar. */
const PANE_STATES = new Set<string>([
  "load-error",
  "load-permission",
  "binary-remote",
  "binary-local",
  "loading",
  "large-file",
]);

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
        if (state === "large-file") {
          // The safe route is the primary, Open anyway secondary (#10111).
          await expect(page.locator(id("file-editor-large-file-download"))).toHaveClass(/primary/);
          await expect(page.locator(id("file-editor-large-file-open"))).not.toHaveClass(/primary/);
        }
        if (state === "large-reload") {
          // Reload anyway may freeze the editor, so it is never the primary (#10111).
          await expect(page.locator(id("file-editor-large-reload-anyway"))).not.toHaveClass(
            /primary/
          );
        }
        if (state === "large-reload-dirty") {
          // Never a Reload anyway over unsaved edits (#10111).
          await expect(page.locator(id("file-editor-large-reload-anyway"))).toHaveCount(0);
        }
        if (state === "save-error") {
          // Reconnect and retry replaces a Retry over the dead link (#8391).
          await expect(page.locator(id("file-editor-save-error-reconnect"))).toHaveClass(/primary/);
          await expect(page.locator(id("file-editor-save-error-retry"))).toHaveCount(0);
        }
        if (state === "session-lost") {
          // No Reconnect is asked for or offered; Start new shell is the primary action.
          await expect(frame).not.toContainText("Reconnect");
          await expect(page.locator(id("file-editor-link-new-shell"))).toHaveClass(/primary/);
          await expect(page.locator(id("file-editor-link-reconnect"))).toHaveCount(0);
        }
        if (state === "reconnecting" || state === "ended") {
          // The path reads as it is: leading "/" first, file name last (#8309).
          const path = page.locator(id("file-editor-filepath"));
          const shown = (await path.innerText()).trim();
          expect(shown.startsWith("/etc/")).toBe(true);
          expect(shown.endsWith("build.example.com.conf")).toBe(true);
          // Named in full by the shared tooltip of its cut name, not a native title (#9873).
          await expect(path).not.toHaveAttribute("title");
          await expect(path.locator("[data-full-text-tooltip]")).toHaveText(PATH);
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

        if (state === "save-pending" || state === "stacked") {
          // One banner for one lost connection: one primary, one local copy (#10112).
          await expect(page.locator(id("file-editor-save-error"))).toHaveCount(0);
          await expect(page.locator(id("file-editor-link-reconnect"))).toHaveClass(/primary/);
          await expect(
            page.locator(`${id("file-editor-link-banner")} .ui-btn--primary`)
          ).toHaveCount(1);
          await expect(frame.getByText("Save a copy on this computer…")).toHaveCount(1);
          await expect(frame).not.toContainText("Reconnect and retry");
        }
        if (state === "stacked") {
          // One primary across every stacked notice: Reconnect and save (#10302).
          await expect(page.locator(".ui-pane-notice .ui-btn--primary")).toHaveCount(1);
          await expect(frame).not.toContainText("Use Save with sudo…");
        }
        if (state === "stacked" || state === "gone-reconnecting") {
          // Save to recreate it writes to the server: off with the toolbar Save's
          // reason, and never a second primary (#10302).
          const recreate = page.locator(id("file-editor-gone-recreate"));
          await expect(recreate).toHaveAttribute("aria-disabled", "true");
          await expect(recreate).not.toHaveClass(/primary/);
          await expect(page.locator(id("file-editor-gone-save-copy"))).not.toHaveAttribute(
            "aria-disabled",
            "true"
          );
          const reason =
            state === "stacked"
              ? "Save is unavailable: the connection was lost"
              : "Save waits until the connection is back";
          await expect(page.locator(id("file-editor-gone-recreate-reason"))).toHaveText(reason);
        }
        if (state === "conflict-ended") {
          // Compare and Reload read the server: off with Save's reason (#10302).
          await expect(page.locator(id("file-editor-disk-changed-keep"))).not.toHaveAttribute(
            "aria-disabled",
            "true"
          );
          for (const action of ["compare", "reload"]) {
            await expect(page.locator(id(`file-editor-disk-changed-${action}`))).toHaveAttribute(
              "aria-disabled",
              "true"
            );
            await expect(page.locator(id(`file-editor-disk-changed-${action}-reason`))).toHaveText(
              "Save is unavailable: the connection was lost"
            );
          }
        }
        if (state === "stacked") {
          // The notices stack in the editor's column, in their order, none overlapping.
          const order = [
            "file-editor-link-banner",
            "file-editor-gone-banner",
            "file-editor-readonly-banner",
          ];
          let bottom = 0;
          for (const testId of order) {
            const box = (await page.locator(id(testId)).boundingBox())!;
            expect(box.y).toBeGreaterThanOrEqual(bottom - 1);
            bottom = box.y + box.height;
          }
        }

        // The real toolbar (#10115) over the buffer: the way on the banners name
        // is on it. Full-pane states replace the editor, toolbar and all.
        if (!PANE_STATES.has(state)) {
          await expect(page.locator(id("file-editor-save-copy"))).toBeVisible();
        }
        if (state === "read-only" || state === "stacked") {
          await expect(page.locator(id("file-editor-save-with-sudo"))).toBeVisible();
          await expect(page.locator(id("file-editor-save"))).toHaveCount(0);
        }
        if (state === "stacked") {
          // A save the editor can't run is never offered on a dropped link (#10119).
          await expect(page.locator(id("file-editor-save-with-sudo"))).toHaveAttribute(
            "aria-disabled",
            "true"
          );
        }
        if (state === "read-only") {
          await expect(page.locator(id("file-editor-save-with-sudo"))).not.toHaveAttribute(
            "aria-disabled",
            "true"
          );
        }
        if (
          state === "reconnecting" ||
          state === "ended" ||
          state === "gone-reconnecting" ||
          state === "conflict-ended"
        ) {
          await expect(page.locator(id("file-editor-save"))).toHaveAttribute(
            "aria-disabled",
            "true"
          );
        }
        if (state === "read-only-copy" || state === "encoding") {
          // Off with its reason, never an enabled Save the app would refuse.
          await expect(page.locator(id("file-editor-save"))).toHaveAttribute(
            "aria-disabled",
            "true"
          );
        }

        const issues = await page.evaluate(auditLayout, {
          root: id("remote-editor-frame"),
          styledClasses: STYLED_CLASSES,
        });
        expect(issues, JSON.stringify(issues, null, 2)).toEqual([]);
        const box = (await page.locator(shows).boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        await parkPointer(page);
        await page.screenshot({
          path: join(DIR, `${state}--${viewport.width}x${viewport.height}--${theme}.png`),
        });
      });
    }
  }
}
