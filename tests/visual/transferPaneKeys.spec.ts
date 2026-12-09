/**
 * #7175: a transfer pane's type-ahead and the ← / → pane switch, on the real
 * `TransferPane`s of the transfer-pane gallery (harness/transfer-pane-list.html).
 * Typing a name in the local list jumps to a row 2,000 rows down (mounting it),
 * → moves focus to the remote list, type-ahead works there too, and ← returns
 * to the local list with its cursor where it was. Screenshots the remote list
 * focused, with the local cursor still on its row, in a dark and a light theme.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { SCREENS } from "./surfaces";

const THEMES = ["dark", "light"] as const;

test.use({ viewport: { width: 960, height: 600 } });

for (const theme of THEMES) {
  test(`transfer panes jump by type-ahead and switch with the arrows in ${theme}`, async ({
    page,
  }, testInfo) => {
    await page.goto(`/tests/visual/harness/transfer-pane-list.html?theme=${theme}`);
    const gallery = page.locator("[data-testid=transfer-pane-list-gallery]");
    await gallery.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    const localList = page.locator("[data-testid=transfer-pane-local-list]");
    const remoteList = page.locator("[data-testid=transfer-pane-remote-list]");
    await localList.focus();

    // Type-ahead jumps far down the virtualized list and mounts the row.
    await page.keyboard.type("capture-2042", { delay: 20 });
    const target = page.locator('[data-testid="transfer-pane-local-row-capture-2042.pcap"]');
    await expect(target).toBeVisible();
    await expect(target).toHaveAttribute("aria-selected", "true");

    // → moves to the remote list; its label names the pane and folder.
    await page.keyboard.press("ArrowRight");
    await expect(remoteList).toBeFocused();
    await expect(remoteList).toHaveAttribute("aria-label", "build.example.com: /srv/app");
    await page.waitForTimeout(800); // let the type-ahead buffer go cold
    await page.keyboard.type("dep", { delay: 20 });
    const deploy = page.locator('[data-testid="transfer-pane-remote-row-deploy.sh"]');
    await expect(deploy).toHaveAttribute("aria-selected", "true");

    const file = join(SCREENS, "transfer-pane-keys", `remote-focused-${theme}.png`);
    await gallery.screenshot({ path: file });
    await testInfo.attach(`transfer pane keys (${theme})`, {
      path: file,
      contentType: "image/png",
    });

    // ← returns to the local list, whose cursor stayed on its row.
    await page.keyboard.press("ArrowLeft");
    await expect(localList).toBeFocused();
    await expect(target).toHaveAttribute("aria-selected", "true");
    await expect(localList).toHaveAttribute(
      "aria-activedescendant",
      (await target.getAttribute("id"))!
    );
  });
}
