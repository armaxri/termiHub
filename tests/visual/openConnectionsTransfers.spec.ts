/**
 * Open connections' Transfers section with a mixed queue (#9406): the
 * Transfers panel's own rows, so a folder copy is one folder row, and the
 * queued, paused, waiting-for-reconnect, retrying and failed rows are listed
 * with the panel's direction arrows, reasons and ghost controls, and the
 * header carries the panel's Pause all / Resume all / Cancel all (#9651). Done and
 * cancelled rows are not open work and stay out. 800x600 and 1280x800, dark.
 * Screenshots and `index.json` land in screens/open-connections-transfers/
 * for the usability review loop.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import { CANCELLED_TRANSFER, FAILED_TRANSFERS } from "./harness/failedTransfers";
import { FOLDER_TRANSFERS } from "./harness/folderTransfers";
import { linkTransfers, RETRYING_NAME, WAITING_NAME } from "./harness/linkTransfers";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "open-connections-transfers");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const id = (testId: string) => `[data-testid="${testId}"]`;
const STAMP = 1_790_000_000_000;

/** A row of its own, by id, with `fields` over a queued 4 MB upload. */
function row(rowId: string, name: string, fields: Record<string, unknown>) {
  return {
    [rowId]: {
      id: rowId,
      sessionId: "visual-sftp-1",
      direction: "upload",
      name,
      path: `/srv/app/${name}`,
      state: "queued",
      transferred: 0,
      totalBytes: 4_194_304,
      percent: 0,
      speedBytesPerSec: null,
      etaSeconds: null,
      updatedAt: STAMP,
      ...fields,
    },
  };
}

/**
 * The mixed queue: a folder copy beside a lone download (both running), a
 * retried and a parked transfer of a dropped link, a queued and a paused
 * file, a failed one, and a done and a cancelled one that stay out.
 */
const FAILED_ID = "visual-transfer-short";
const QUEUE: Record<string, unknown> = {
  ...FOLDER_TRANSFERS,
  ...linkTransfers("visual-sftp-1"),
  ...row("visual-oc-queued", "schema.sql", {}),
  ...row("visual-oc-paused", "dump.sql.gz", {
    state: "paused",
    transferred: 1_048_576,
    percent: 25,
  }),
  [FAILED_ID]: FAILED_TRANSFERS[FAILED_ID],
  ...row("visual-oc-done", "favicon.ico", {
    state: "completed",
    transferred: 4_194_304,
    percent: 100,
  }),
  [CANCELLED_TRANSFER.id as string]: CANCELLED_TRANSFER,
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot with the mixed queue and open Open connections. */
async function openModal(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((transfers) => {
    window.__VISUAL_SCENARIO__ = { transfers };
  }, QUEUE);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), "dark");
  // The docked panel collapses so only the dialog lists the rows.
  await page.locator(id("transfer-minimize")).click();
  await page.locator(id("activity-bar-settings")).click();
  await page.locator(id("settings-menu-open-connections")).click();
  await page.locator(id("open-connections-transfers-section")).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      [
        {
          name: "transfers",
          situation:
            "Open connections with a mixed transfer queue: a folder copy, a lone download, " +
            "a retried and a parked transfer of a dropped link, a queued, a paused and a " +
            "failed file. What is still going on, what needs you, and how do you stop it all?",
          screenshots: WINDOWS.map((w) => `transfers--${w.width}x${w.height}.png`),
        },
      ],
      null,
      2
    )}\n`
  );
});

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(`open connections transfers at ${size}`, () => {
    test.use({ viewport, colorScheme: "dark" });

    test("the panel's rows, the open ones", async ({ page }) => {
      await openModal(page);
      const section = page.locator(id("open-connections-transfers-section"));
      const list = section.locator(id("open-connections-transfers"));
      const names = list.locator('[role="treeitem"][aria-level="1"]');
      // Folder copy, lone download, retrying, waiting, queued, paused, failed.
      await expect(names).toHaveCount(7);
      await expect(section.locator(".oc-section__count")).toHaveText("7");
      await expect(list.locator(id("transfer-folder"))).toHaveCount(1);
      await expect
        .soft(list.locator(id("transfer-folder")).locator(id("transfer-row-name")).first())
        .toHaveText("site");
      for (const name of [RETRYING_NAME, WAITING_NAME, "schema.sql", "dump.sql.gz"]) {
        await expect.soft(list.getByText(name, { exact: true }), `${name} listed`).toBeVisible();
      }
      await expect.soft(list.getByText("favicon.ico")).toHaveCount(0);
      await expect.soft(list.getByText("backup.tar", { exact: true })).toHaveCount(0);
      await expect.soft(list.locator(id("transfer-row-failure")).first()).toBeVisible();
      // The header says the states as the panel header does, failures marked.
      const summary = section.locator(".oc-section__summary");
      await expect.soft(summary).toContainText("1 queued");
      await expect.soft(summary.locator(id("transfer-summary-failed"))).toBeVisible();
      // The panel's ghost controls, never a red text Cancel.
      await expect.soft(list.locator(".ui-btn--danger")).toHaveCount(0);
      await expect.soft(list.locator(id("transfer-cancel")).first()).toBeVisible();
      // The panel's own bulk controls (#9651): Pause all and Resume all beside
      // the danger Cancel all, in the panel's order.
      const bulk = section.locator(id("open-connections-transfers-bulk"));
      await expect(bulk).toBeVisible();
      const bulkIds = await bulk
        .locator("button")
        .evaluateAll((buttons) => buttons.map((b) => b.getAttribute("data-testid")));
      expect
        .soft(bulkIds)
        .toEqual([
          "open-connections-transfers-pause-all",
          "open-connections-transfers-resume-all",
          "open-connections-transfers-cancel-all",
        ]);
      await expect
        .soft(bulk.locator(id("open-connections-transfers-cancel-all")))
        .toHaveClass(/ui-btn--danger/);

      await section.scrollIntoViewIfNeeded();
      await parkPointer(page);
      await settle(page);
      await page.screenshot({ path: join(DIR, `transfers--${size}.png`) });
    });
  });
}
