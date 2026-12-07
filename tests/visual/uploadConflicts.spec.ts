/**
 * A multi-file upload's name conflicts (#6543, after #6521), in the rendered
 * app at the minimum window and the usual one, in dark and light. Three files
 * are dropped from the OS onto the file browser, two of them already in its
 * folder:
 *
 * - the batch question: "2 of 3 items already exist in …", a radio list of
 *   what to do with them all, or "Choose for each item";
 * - the per-item prompt that follows: "Conflict 1 of 2", the size and date of
 *   the existing and the new copy with the newer one marked (#6621), Cancel
 *   upload / Skip / Keep both / Upload and replace, and "Do the same for the
 *   rest".
 *
 * The footer buttons must stay inside the dialog with their labels whole. The
 * batch footer stays on one row, and so do the per-item footer's four buttons
 * (#6547).
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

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
const DIALOG = "[data-testid=file-move-conflict-dialog]";
const id = (testId: string) => `[data-testid="${testId}"]`;

/** Dropped from the OS: two names already in /home/visual (the `fileListing` rows). */
const DROPPED = ["/tmp/drop/notes.md", "/tmp/drop/report.pdf", "/tmp/drop/todo.txt"];

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot in `theme` with the file browser open on its local listing. */
async function bootFiles(page: Page, theme: string): Promise<void> {
  // A live local terminal gives the file browser its local mode (#5591).
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { terminal: true, fileListing: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      addTab(...args: unknown[]): string;
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    state.addTab("Shell", "local", { type: "local", config: {} }, { contentType: "terminal" });
    if (state.sidebarView !== "files" || state.sidebarCollapsed) state.setSidebarView("files");
  });
  await page.locator(id("file-row-notes.md")).waitFor();
}

/** Drop `paths` from the OS onto the middle of the file browser. */
async function osDrop(page: Page, paths: string[]): Promise<void> {
  const box = (await page.locator(".file-browser").boundingBox())!;
  const position = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.evaluate(
    async ([p, pos]) => {
      await window.__visual.emit("tauri://drag-enter", { paths: p, position: pos });
      await window.__visual.emit("tauri://drag-drop", { paths: p, position: pos });
    },
    [paths, position] as const
  );
}

/** The dialog's footer buttons: their labels, rows (by top) and whether each sits inside. */
async function footer(page: Page) {
  return page.locator(DIALOG).evaluate((dialog) => {
    const box = dialog.getBoundingClientRect();
    const buttons = Array.from(dialog.querySelectorAll<HTMLElement>("button")).filter((b) =>
      /^(Cancel|Skip|Keep|Upload)/.test((b.textContent ?? "").trim())
    );
    return {
      labels: buttons.map((b) => (b.textContent ?? "").trim()),
      tops: [...new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top)))],
      outside: buttons
        .filter((b) => {
          const r = b.getBoundingClientRect();
          return r.left < box.left - 1 || r.right > box.right + 1;
        })
        .map((b) => (b.textContent ?? "").trim()),
      cut: buttons
        .filter((b) => b.scrollWidth > b.clientWidth + 1)
        .map((b) => (b.textContent ?? "").trim()),
    };
  });
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  for (const theme of ["dark", "light"]) {
    test.describe(`upload conflicts at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shoot(page: Page, name: string): Promise<void> {
        await settle(page);
        const path = join(SCREENS, "upload-conflicts", `${name}--${size}--${theme}.png`);
        await page.screenshot({ path });
        await test.info().attach(`${name} (${size}, ${theme})`, { path, contentType: "image/png" });
      }

      async function audit(page: Page, name: string): Promise<void> {
        const issues = await page.evaluate(auditLayout, {
          root: DIALOG,
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues, name).toEqual([]);
      }

      test("the batch question, then the per-item prompt", async ({ page }) => {
        await bootFiles(page, theme);
        await osDrop(page, DROPPED);

        const dialog = page.locator(DIALOG);
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText("Some items already exist");
        await expect(dialog).toContainText("2 of 3 items already exist in /home/visual");
        await expect(page.locator(id("file-batch-conflict-skip"))).toBeVisible();
        await expect(page.locator(id("file-batch-conflict-keep-both"))).toBeVisible();
        await expect(page.locator(id("file-batch-conflict-replace"))).toBeVisible();
        await expect(page.locator(id("file-batch-conflict-per-item"))).toBeVisible();
        await audit(page, "batch question");
        const batch = await footer(page);
        expect.soft(batch.tops.length, `batch footer on one row: ${batch.labels}`).toBe(1);
        expect.soft(batch.outside, "batch footer buttons inside the dialog").toEqual([]);
        expect.soft(batch.cut, "batch footer labels whole").toEqual([]);
        await shoot(page, "batch-question");

        await page.locator(id("file-batch-conflict-per-item")).click();
        // With "Choose for each item" picked the confirm reads "Continue" (#6554).
        await expect(page.locator(id("file-move-conflict-confirm"))).toHaveText("Continue");
        await page.locator(id("file-move-conflict-confirm")).click();

        await expect(dialog).toContainText("Conflict 1 of 2.");
        await expect(dialog).toContainText('"notes.md" already exists in /home/visual');
        const applyToRest = page.locator(id("file-move-conflict-apply-to-rest"));
        await expect(applyToRest).toBeVisible();
        await expect(dialog).toContainText("Do the same for the rest");
        // Size and date of both copies, the newer one marked (#6621).
        await expect(page.locator(id("file-conflict-existing"))).toContainText("1.8 KB");
        await expect(page.locator(id("file-conflict-incoming"))).toContainText("2.0 KB");
        await expect(page.locator(id("file-conflict-incoming-newer"))).toBeVisible();
        await expect(page.locator(id("file-conflict-existing-newer"))).toHaveCount(0);
        await audit(page, "per-item prompt");
        const item = await footer(page);
        expect(item.labels).toEqual(
          expect.arrayContaining(["Cancel upload", "Skip", "Keep both", "Upload and replace"])
        );
        // All four buttons share one row at every size (#6547, fixed by #6554).
        expect.soft(item.tops.length, `per-item footer on one row: ${item.labels}`).toBe(1);
        expect.soft(item.outside, "per-item footer buttons inside the dialog").toEqual([]);
        expect.soft(item.cut, "per-item footer labels whole").toEqual([]);
        await shoot(page, "per-item-prompt");
      });
    });
  }
}
