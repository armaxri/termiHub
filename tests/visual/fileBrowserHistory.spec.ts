/**
 * #7101: Back / Forward in the sidebar file browser and the transfer panes.
 * The header galleries render Back with a folder to return to and Forward
 * with none. Checks that both sit before Up, that the tooltip names name the
 * target folder, that Forward reads as unavailable, and that a transfer pane,
 * wide or narrow, draws the sidebar's action row (#8315); then
 * screenshots one sidebar header and the wide and narrow panes in dark and
 * light.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

import { SCREENS } from "./surfaces";

const THEMES = ["dark", "light"] as const;

test.use({ viewport: { width: 1000, height: 900 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );
}

/** The `data-testid`s of the visible buttons in `scope`, in order. */
async function visibleButtons(scope: Locator): Promise<string[]> {
  return scope.evaluate((el) =>
    Array.from(el.querySelectorAll<HTMLElement>("button[data-testid]"))
      .filter((b) => b.offsetParent !== null)
      .map((b) => b.dataset.testid ?? "")
  );
}

async function capture(target: Locator, name: string, testInfo: TestInfo) {
  const file = join(SCREENS, "file-browser-history", `${name}.png`);
  await target.screenshot({ path: file });
  await testInfo.attach(name, { path: file, contentType: "image/png" });
}

test("Back and Forward sit before Up and name their folders", async ({ page }, testInfo) => {
  for (const theme of THEMES) {
    await page.goto(`/tests/visual/harness/file-browser-header.html?theme=${theme}`);
    await page.locator("[data-testid=file-browser-header-gallery]").waitFor();
    await settle(page);
    for (const id of ["short-local", "narrow-local"]) {
      const cell = page.locator(`[data-testid=fbg-cell-${id}]`);
      const row = cell.locator("[data-testid=file-browser-actions]");
      expect((await visibleButtons(row)).slice(0, 3), `${theme}/${id}`).toEqual([
        "file-browser-back",
        "file-browser-forward",
        "file-browser-up",
      ]);
      await expect(row.locator("[data-testid=file-browser-back]")).toHaveAttribute(
        "aria-label",
        "Back to config"
      );
      await expect(row.locator("[data-testid=file-browser-back]")).toBeEnabled();
      await expect(row.locator("[data-testid=file-browser-forward]")).toBeDisabled();
    }
    await capture(page.locator("[data-testid=fbg-cell-short-local]"), `sidebar-${theme}`, testInfo);

    await page.goto(`/tests/visual/harness/transfer-pane-paths.html?theme=${theme}`);
    await page.locator("[data-testid=transfer-pane-paths-gallery]").waitFor();
    await settle(page);
    // The pane's action row is the sidebar's (#8315): the same pinned
    // navigation in the same order, at every width.
    const wide = page.locator("[data-testid=tpg-cell-long-remote]");
    const navOf = async (cell: Locator) =>
      (await visibleButtons(cell.locator("[data-testid$=-actions][role=toolbar]")))
        .map((t) => t.split("-").pop())
        .slice(0, 4);
    expect(await navOf(wide)).toEqual(["back", "forward", "up", "refresh"]);
    await expect(wide.locator("[data-testid$=-back]")).toHaveAttribute(
      "aria-label",
      "web-01: Back to config"
    );
    await expect(wide.locator("[data-testid$=-up]")).toHaveAttribute("data-icon", "corner-left-up");
    // A narrow pane keeps them too: the row has a line of its own.
    const narrow = page.locator("[data-testid=tpg-cell-narrow-remote]");
    expect(await navOf(narrow)).toEqual(["back", "forward", "up", "refresh"]);
    await capture(wide, `transfer-pane-wide-${theme}`, testInfo);
    await capture(narrow, `transfer-pane-narrow-${theme}`, testInfo);
  }
});
