/**
 * #6643: the transfer view's panes with a large folder, rendered by the real
 * `TransferPane`s in a gallery (harness/transfer-pane-list.html). Checks that
 * a 3,000-entry folder mounts only a window of rows, that the sort headers,
 * filter box, hidden toggle and Modified / Size columns show, that a range
 * selection highlights, and that dragging the selection over a folder row in
 * the other pane highlights that row (and only it) and drops into it; then
 * screenshots the drag in every built-in theme. #6662: the remote pane's
 * picker replaces its title, and both panes' headers, path bars and first
 * rows share a top edge.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { SCREENS } from "./surfaces";

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"] as const;

test.use({ viewport: { width: 960, height: 600 } });

for (const theme of THEMES) {
  test(`transfer panes virtualize, sort and take drops on a folder row in ${theme}`, async ({
    page,
  }, testInfo) => {
    await page.goto(`/tests/visual/harness/transfer-pane-list.html?theme=${theme}`);
    const gallery = page.locator("[data-testid=transfer-pane-list-gallery]");
    await gallery.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    // #6662: the picker names the remote connection, so no cut title repeats
    // it, and the two panes line up row by row.
    const remote = page.locator("[data-testid=transfer-pane-remote]");
    await expect(remote.locator("[data-testid=transfer-view-remote-picker]")).toBeVisible();
    await expect(remote.locator(".transfer-pane__title")).toHaveCount(0);
    const top = async (selector: string) => (await page.locator(selector).boundingBox())!.y;
    for (const [what, part] of [
      ["header", ".transfer-pane__header"],
      ["path bar", ".transfer-pane__toolbar"],
      ["first row", ".transfer-pane__row"],
    ] as const) {
      const localTop = await top(`[data-testid=transfer-pane-local] ${part} >> nth=0`);
      const remoteTop = await top(`[data-testid=transfer-pane-remote] ${part} >> nth=0`);
      expect(Math.abs(localTop - remoteTop), `the panes' ${what}s share a top edge`).toBeLessThan(
        1
      );
    }
    const headerHeight = async (side: string) =>
      (await page
        .locator(`[data-testid=transfer-pane-${side}] .transfer-pane__header`)
        .boundingBox())!.height;
    expect(await headerHeight("local"), "both headers are the same height").toBeCloseTo(
      await headerHeight("remote"),
      0
    );

    // A 3,000-entry folder mounts only the visible window of rows.
    const localRows = page.locator("[data-testid^=transfer-pane-local-row-]");
    await expect(localRows.first()).toBeVisible();
    const mounted = await localRows.count();
    expect(mounted, "only a window of the 3,001 rows is mounted").toBeLessThan(60);

    for (const id of ["filter", "more-actions", "sort-name", "sort-modified", "sort-size"]) {
      await expect(page.locator(`[data-testid=transfer-pane-local-${id}]`), id).toBeVisible();
    }
    // #7145: hidden entries are listed by default and read apart by a dimmed name.
    for (const name of [".ssh", ".env"]) {
      const hidden = page.locator(`[data-testid="transfer-pane-remote-row-${name}"]`);
      await expect(hidden, `${name} is listed by default`).toBeVisible();
      await expect(hidden.locator(".file-browser__name")).toHaveClass(/file-browser__name--hidden/);
    }
    await expect(
      page.locator("[data-testid=transfer-pane-remote-row-logs] .file-browser__name")
    ).not.toHaveClass(/file-browser__name--hidden/);
    const firstFile = page.locator('[data-testid="transfer-pane-local-row-capture-0000.pcap"]');
    await expect(firstFile.locator(".file-browser__modified")).not.toHaveText("");
    await expect(firstFile.locator(".file-browser__size")).not.toHaveText("");

    // Select three files, then drag them onto the remote "logs" folder.
    await firstFile.click();
    const third = page.locator('[data-testid="transfer-pane-local-row-capture-0002.pcap"]');
    await third.click({ modifiers: ["Shift"] });
    await expect(page.locator(".transfer-pane__row.ui-row--selected")).toHaveCount(3);
    // #10047: "3 selected · Clear" sits above the rows, under the column
    // header, as in every list.
    const countLine = page.locator("[data-testid=transfer-pane-local-selected-count]");
    await expect(countLine).toContainText("3 selected");
    const lineBox = (await countLine.boundingBox())!;
    expect(lineBox.y, "the count line is under the column header").toBeGreaterThanOrEqual(
      (await top("[data-testid=transfer-pane-local-sort-name]")) + 1
    );
    expect(lineBox.y + lineBox.height, "the count line is above the rows").toBeLessThanOrEqual(
      (await top("[data-testid=transfer-pane-local-list]")) + 1
    );

    const target = page.locator("[data-testid=transfer-pane-remote-row-logs]");
    const from = (await third.boundingBox())!;
    const to = (await target.boundingBox())!;
    await page.mouse.move(from.x + 40, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 60, from.y + from.height / 2, { steps: 3 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await expect(target).toHaveAttribute("data-drop-highlight", "valid");
    await expect(page.locator(".ui-row--drop-over")).toHaveCount(1);
    // The folder row takes the drop, not the pane around it.
    await expect(page.locator(".transfer-pane.ui-row-list--drop-over")).toHaveCount(0);

    const file = join(SCREENS, "transfer-pane-list", `drag-over-folder-${theme}.png`);
    await gallery.screenshot({ path: file });
    await testInfo.attach(`transfer pane list (${theme})`, {
      path: file,
      contentType: "image/png",
    });

    await page.mouse.up();
    await expect(page.locator("body")).toHaveAttribute("data-last-drop", "/srv/app/logs");
    await expect(page.locator(".ui-row--drop-over")).toHaveCount(0);

    // dnd-kit's pointer sensor keeps a capture-phase click swallower on the
    // document for ~50 ms after a drag ends (so the drop does not also click
    // what lies under it); a click in that window never reaches React. Wait
    // until a probe click propagates past the document again.
    await page.waitForFunction(() => {
      let reached = false;
      const probe = () => {
        reached = true;
      };
      document.body.addEventListener("click", probe);
      document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      document.body.removeEventListener("click", probe);
      return reached;
    });

    // Each click on the Size header re-sorts: ascending, then descending.
    const size = page.locator("[data-testid=transfer-pane-local-sort-size]");
    await size.click();
    await expect(size).toHaveAttribute("aria-label", "Size, sorted ascending");
    await size.click();
    await expect(size).toHaveAttribute("aria-label", "Size, sorted descending");
  });
}

// #8998: a pane's row menu draws the sidebar File browser's shared rows: one
// "Copy as text" row holding Copy name and Copy path, and the system file
// manager item for a local entry only.
test("a pane row menu offers Copy as text, and the file manager item for a local file", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/visual/harness/transfer-pane-list.html?theme=dark");
  await page.locator("[data-testid=transfer-pane-list-gallery]").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  const localFile = page.locator('[data-testid="transfer-pane-local-row-capture-0000.pcap"]');
  await localFile.click({ button: "right" });
  const local = (id: string) => page.locator(`[data-testid=transfer-pane-local-menu-${id}]`);
  // #9598: the view's copy leads the row's menu, named for the other pane,
  // and a file opens in the editor as from the sidebar File browser.
  await expect(local("copy-to-other")).toHaveText(/Copy to build\.example\.com/);
  await expect(local("copy-to-other")).toContainText("F5");
  await expect(local("edit")).toBeVisible();
  await expect(local("open-in-explorer")).toBeVisible();
  await expect(local("copy-text")).toHaveText(/Copy as text/);
  await expect(local("copy-name"), "Copy name sits in the submenu").toHaveCount(0);
  await local("copy-text").hover();
  await expect(local("copy-name")).toBeVisible();
  await expect(local("copy-path")).toBeVisible();
  const file = join(SCREENS, "transfer-pane-list", "row-menu-local-dark.png");
  await page.screenshot({ path: file });
  await testInfo.attach("transfer pane local row menu", { path: file, contentType: "image/png" });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(local("copy-text")).toHaveCount(0);

  await page.locator("[data-testid=transfer-pane-remote-row-logs]").click({ button: "right" });
  const remote = (id: string) => page.locator(`[data-testid=transfer-pane-remote-menu-${id}]`);
  await expect(remote("copy-text")).toBeVisible();
  await expect(remote("copy-to-other")).toHaveText(/Copy to Local/);
  await expect(remote("open")).toBeVisible();
  const remoteShot = join(SCREENS, "transfer-pane-list", "row-menu-remote-dark.png");
  await page.screenshot({ path: remoteShot });
  await testInfo.attach("transfer pane remote row menu", {
    path: remoteShot,
    contentType: "image/png",
  });
  await expect(remote("open-in-explorer"), "a remote entry has no file manager item").toHaveCount(
    0
  );
});

// #9610: a pane row's menu also offers the sidebar's attribute and editor
// rows, run on the pane's side: a local file's Change permissions (naming its
// mode), Change owner, Create symlink… and Open in VS Code; a local folder's
// Open folder in VS Code and Open a terminal here.
test("a local pane row menu offers permissions, owner, symlink, VS Code and a terminal", async ({
  page,
}, testInfo) => {
  await page.goto("/tests/visual/harness/transfer-pane-list.html?theme=dark");
  await page.locator("[data-testid=transfer-pane-list-gallery]").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const local = (id: string) => page.locator(`[data-testid=transfer-pane-local-menu-${id}]`);

  await page
    .locator('[data-testid="transfer-pane-local-row-capture-0000.pcap"]')
    .click({ button: "right" });
  await expect(local("vscode")).toHaveText(/Open in VS Code/);
  await expect(local("permissions")).toHaveText(/Change permissions/);
  await expect(local("permissions-mode")).toHaveText("rw-r--r--");
  await expect(local("owner")).toHaveText(/Change owner/);
  await expect(local("symlink")).toHaveText(/Create symlink/);
  await expect(local("delete")).toBeInViewport();
  const fileShot = join(SCREENS, "transfer-pane-list", "row-menu-local-attributes-dark.png");
  await page.screenshot({ path: fileShot });
  await testInfo.attach("transfer pane local row menu, attribute rows", {
    path: fileShot,
    contentType: "image/png",
  });
  await page.keyboard.press("Escape");
  await expect(local("permissions")).toHaveCount(0);

  await page.locator("[data-testid=transfer-pane-local-row-raw]").click({ button: "right" });
  await expect(local("open-folder-vscode")).toHaveText(/Open folder in VS Code/);
  await expect(local("open-terminal-here")).toHaveText(/Open a terminal here/);
  const folderShot = join(SCREENS, "transfer-pane-list", "row-menu-local-folder-dark.png");
  await page.screenshot({ path: folderShot });
  await testInfo.attach("transfer pane local folder row menu", {
    path: folderShot,
    contentType: "image/png",
  });
});
