/**
 * #7101: Back / Forward in the sidebar file browser and the transfer panes.
 * The header galleries render Back with a folder to return to and Forward
 * with none. Checks that both sit before Up, that the tooltip names name the
 * target folder, that Forward reads as unavailable, and that a narrow transfer
 * pane drops Forward (not Back or Up) to keep its path legible; then
 * screenshots one sidebar header and the wide and narrow panes in dark and
 * light.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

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

async function capture(page: Page, target: Locator, name: string, testInfo: test.TestInfo) {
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
    await capture(
      page,
      page.locator("[data-testid=fbg-cell-short-local]"),
      `sidebar-${theme}`,
      testInfo
    );

    await page.goto(`/tests/visual/harness/transfer-pane-paths.html?theme=${theme}`);
    await page.locator("[data-testid=transfer-pane-paths-gallery]").waitFor();
    await settle(page);
    const wide = page.locator("[data-testid=tpg-cell-long-remote]");
    expect(
      (await visibleButtons(wide.locator(".transfer-pane__nav"))).map((t) => t.split("-").pop())
    ).toEqual(["back", "forward", "up"]);
    await expect(wide.locator("[data-testid$=-back]")).toHaveAttribute(
      "aria-label",
      "web-01: Back to config"
    );
    // A narrow pane drops Forward, not Back or Up, to keep its path legible.
    const narrow = page.locator("[data-testid=tpg-cell-narrow-remote]");
    expect(
      (await visibleButtons(narrow.locator(".transfer-pane__nav"))).map((t) => t.split("-").pop())
    ).toEqual(["back", "up"]);
    await capture(page, wide, `transfer-pane-wide-${theme}`, testInfo);
    await capture(page, narrow, `transfer-pane-narrow-${theme}`, testInfo);
  }
});
