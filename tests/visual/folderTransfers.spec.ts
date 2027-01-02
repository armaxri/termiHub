/**
 * A folder copy in the Transfers panel (#9133), in the rendered app at the
 * minimum window and the usual one: one folder row with the folder's bar
 * against its planned total (#9215), "2 of 20 files" though only five files
 * started, and the first failure on its reason line, collapsed by
 * default beside a file copied on its own; then opened, with its five file
 * rows beneath it on the same column grid. The header counts the copy once.
 *
 * The confirms a Cancel or Remove asks when it would discard real work
 * (#10186), in dark and light: a folder row's Cancel, a row's Cancel and
 * Cancel all (#9742, each offering Pause instead), and Remove of a failed
 * download that keeps a large partial (#9200).
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import { FOLDER_TRANSFERS, LARGE_TRANSFERS } from "./harness/folderTransfers";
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

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`a folder copy in the Transfers panel at ${size}`, () => {
    test.use({ viewport });

    test("one folder row, collapsed and opened", async ({ page }) => {
      await page.addInitScript((transfers) => {
        window.__VISUAL_SCENARIO__ = { transfers };
      }, FOLDER_TRANSFERS);
      await page.goto("/tests/visual/harness/index.html");
      await page.waitForFunction(() => window.__visual !== undefined);
      await page.locator("[data-testid=sidebar]").waitFor();
      await page.evaluate((t) => window.__visual.applyTheme(t), "dark");
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const panel = page.locator("[data-testid=transfer-queue]");
      await expect(panel.locator("[data-testid=transfer-row]")).toHaveCount(2);
      // The copy counts once: it and the lone download both run. Its failed
      // file still counts as a failure while it runs (#9293).
      const summary = panel.locator("[data-testid=transfer-queue-summary]");
      await expect(summary).toHaveText("2 transferring · 1 failed");
      await expect(summary.locator("[data-testid=transfer-summary-failed]")).toHaveText("1 failed");
      const folder = panel.locator("[data-testid=transfer-folder] > [data-testid=transfer-row]");
      await expect(folder.locator("[data-testid=transfer-row-name]")).toHaveText("site");
      // The copy planned its walk (#9215): the row counts the planned files,
      // and its bar runs against the planned bytes (4.8 of 40 MB sent).
      await expect(folder.locator("[data-testid=transfer-row-status]")).toHaveText("2 of 20 files");
      await expect(folder.locator("[role=progressbar]").first()).toHaveAttribute(
        "aria-valuenow",
        "12"
      );
      await expect(folder.locator("[data-testid=transfer-row-reason]")).toContainText(
        "1 file failed."
      );
      await expect(folder.locator("[data-testid=transfer-row-reason]")).toContainText("config.yml");
      const toggle = panel.locator("[data-testid=transfer-folder-toggle]");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");

      const audit = async (label: string) => {
        const issues = await page.evaluate(auditLayout, {
          root: "[data-testid=transfer-queue]",
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues, `${label}: transfers panel layout`).toEqual([]);
      };
      await audit("collapsed");
      await parkPointer(page);
      const collapsed = join(SCREENS, "folder-transfers", `collapsed--${size}.png`);
      await page.screenshot({ path: collapsed });
      await test
        .info()
        .attach(`collapsed (${size})`, { path: collapsed, contentType: "image/png" });

      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      const files = panel.locator("[data-testid=transfer-folder-files] [data-testid=transfer-row]");
      await expect(files).toHaveCount(5);
      // The file rows lay their cells on the panel's one column grid (#8473).
      const bars = await panel
        .locator("[data-testid=transfer-row] [role=progressbar]")
        .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
      expect(new Set(bars).size, "every bar starts at one x").toBe(1);
      await audit("opened");
      await parkPointer(page);
      const opened = join(SCREENS, "folder-transfers", `expanded--${size}.png`);
      await page.screenshot({ path: opened });
      await test.info().attach(`expanded (${size})`, { path: opened, contentType: "image/png" });
    });
  });
}

/** The confirm states and what a reviewer should ask of each (#10186). */
const CONFIRMS = {
  "cancel-folder": "Cancel a folder copy that has copied 1.5 GB: is it clear what is lost?",
  "cancel-row": "Cancel one large download: is Pause offered as the safe way?",
  "cancel-all": "Cancel every transfer: how many, and how much copied work goes?",
  "discard-partial": "Remove a failed download that kept 312 MB: is it clear Retry could resume?",
} as const;

/** Boot the app with the large transfers docked in the Transfers panel. */
async function openLargeTransfers(page: Page, theme: string): Promise<void> {
  await page.addInitScript((transfers) => {
    window.__VISUAL_SCENARIO__ = { transfers };
  }, LARGE_TRANSFERS);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(page.locator("[data-testid=transfer-queue] [data-testid=transfer-row]")).toHaveCount(
    3
  );
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  for (const theme of ["dark", "light"]) {
    test.describe(`the Cancel and Remove confirms at ${size}, ${theme}`, () => {
      test.use({ viewport });

      test("each confirm says what it discards (#10186)", async ({ page }) => {
        await openLargeTransfers(page, theme);
        const panel = page.locator("[data-testid=transfer-queue]");
        const dialog = page.locator("[role=alertdialog]");
        const rowNamed = (name: string) =>
          panel.locator("[data-testid=transfer-row]").filter({
            has: page.locator("[data-testid=transfer-row-name]", { hasText: name }),
          });

        const shoot = async (state: keyof typeof CONFIRMS) => {
          await expect(dialog).toBeVisible();
          const issues = await page.evaluate(auditLayout, {
            root: "[role=alertdialog]",
            styledClasses: STYLED_CLASSES,
          });
          expect.soft(issues, `${state} (${size}, ${theme}): confirm layout`).toEqual([]);
          await parkPointer(page);
          const path = join(SCREENS, "folder-transfers", `${state}--${size}--${theme}.png`);
          await page.screenshot({ path });
          await test.info().attach(`${state}: ${CONFIRMS[state]} (${size}, ${theme})`, {
            path,
            contentType: "image/png",
          });
          await page.keyboard.press("Escape");
          await expect(dialog).toHaveCount(0);
        };

        await rowNamed("videos").locator("[data-testid=transfer-cancel]").click();
        await expect(dialog).toContainText("Cancel folder “videos”?");
        await expect(page.locator("[data-testid=transfer-cancel-dialog-alternate]")).toHaveText(
          "Pause instead"
        );
        await shoot("cancel-folder");

        await rowNamed("ubuntu-24.04").locator("[data-testid=transfer-cancel]").click();
        await expect(dialog).toContainText("Cancel “ubuntu-24.04-desktop-amd64.iso”?");
        await shoot("cancel-row");

        await panel.locator("[data-testid=transfer-cancel-all]").click();
        await expect(dialog).toContainText("Cancel 4 transfers?");
        await expect(page.locator("[data-testid=transfer-cancel-all-dialog-confirm]")).toHaveText(
          "Cancel transfers"
        );
        await shoot("cancel-all");

        await rowNamed("dataset-2026.tar").locator("[data-testid=transfer-remove]").click();
        await expect(dialog).toContainText("Discard the partial download?");
        await expect(page.locator("[data-testid=transfer-discard-partial-confirm]")).toHaveText(
          "Remove and discard"
        );
        await shoot("discard-partial");
      });
    });
  }
}
