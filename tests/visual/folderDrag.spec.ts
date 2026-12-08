/**
 * Dragging a connection folder (#6839), in the rendered app: a folder dragged
 * over another folder highlights it as the drop target and the drag preview
 * names the folder; dropping nests it and offers Undo. A folder dragged over
 * one of its own subfolders shows the no-drop state, and dropping there is
 * refused with the reason. Screenshots of both drags land in screens/ for human
 * review, in the dark and light themes.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

// Customers and Lab come with the icon-style rows; Work holds Work/Dev.
const SCENARIO: VisualScenario = {
  populated: true,
  iconStyles: true,
  answers: { move_folder: "Customers/Lab" },
};
const folderRow = (page: Page, id: string) => page.locator(`[data-testid="folder-toggle-${id}"]`);

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/**
 * Press near the top of `from`, move past the 8px activation distance, then
 * over the bottom edge of `to`: the drag preview then hangs below the pointer,
 * so the target's drop state stays visible in the screenshot.
 */
async function dragOver(page: Page, from: Locator, to: Locator): Promise<void> {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  const grabY = a.y + 2;
  await page.mouse.move(a.x + a.width / 2, grabY);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2, grabY + 12, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height - 2, { steps: 12 });
  await settle(page);
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await folderRow(page, "Lab").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

for (const theme of ["dark", "light"] as const) {
  test(`a folder dragged onto another folder nests there (${theme})`, async ({
    page,
  }, testInfo) => {
    await boot(page, theme);
    const target = folderRow(page, "Customers");
    await dragOver(page, folderRow(page, "Lab"), target);

    await expect(page.locator("[data-testid=connection-tree-folder-drag-overlay]")).toContainText(
      "Lab"
    );
    await expect(target).toHaveClass(/connection-tree__folder--drop-over/);
    // An accepted target gives no reason (#6895).
    await expect(page.locator("[data-testid=connection-tree-folder-drag-refusal]")).toHaveCount(0);
    const file = join(SCREENS, "folder-drag", `nest-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`folder dragged onto a folder (${theme})`, {
      path: file,
      contentType: "image/png",
    });

    await page.mouse.up();
    const invoked = await page.evaluate(() => window.__VISUAL_INVOKED__ ?? []);
    expect(invoked).toContain("move_folder");
    await expect(page.locator("[data-testid=folder-move-undo-toast]")).toContainText(
      "Moved “Lab” into “Customers”"
    );
  });

  test(`a folder dragged onto its own subfolder is refused (${theme})`, async ({
    page,
  }, testInfo) => {
    await boot(page, theme);
    const sub = folderRow(page, "Work/Dev");
    await dragOver(page, folderRow(page, "Work"), sub);

    await expect(sub).toHaveClass(/connection-tree__folder--drop-refused/);
    await expect(sub).not.toHaveClass(/connection-tree__folder--drop-over/);
    // The drag preview says why, while dragging (#6895): below the folder's
    // name, inside the preview, in the refused outline's colour.
    const overlay = page.locator("[data-testid=connection-tree-folder-drag-overlay]");
    const reason = page.locator("[data-testid=connection-tree-folder-drag-refusal]");
    await expect(reason).toHaveText(
      "A folder cannot be moved into itself or one of its subfolders"
    );
    const layout = await reason.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const parent = el.parentElement!.getBoundingClientRect();
      const name = el.parentElement!.querySelector("span:not([role])")!.getBoundingClientRect();
      return {
        inside:
          box.left >= parent.left - 0.5 &&
          box.right <= parent.right + 0.5 &&
          box.bottom <= parent.bottom + 0.5,
        below: box.top >= name.bottom - 0.5,
        clipped: el.scrollWidth > el.clientWidth + 1,
        inViewport: box.left >= 0 && box.right <= window.innerWidth,
      };
    });
    expect(layout).toEqual({ inside: true, below: true, clipped: false, inViewport: true });
    await expect(overlay).toContainText("Work");
    const file = join(SCREENS, "folder-drag", `refused-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`folder dragged onto its subfolder (${theme})`, {
      path: file,
      contentType: "image/png",
    });

    await page.mouse.up();
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(
      "cannot be moved into itself or one of its subfolders"
    );
    const invoked = await page.evaluate(() => window.__VISUAL_INVOKED__ ?? []);
    expect(invoked).not.toContain("move_folder");
  });
}
