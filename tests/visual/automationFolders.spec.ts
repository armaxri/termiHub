/**
 * One folder look (#7907), in the rendered app: a connection folder and an
 * automation folder are drawn by the same row (`TreeFolderRow`), so their
 * height, indent, chevron, icon, name and count read the same. The automation
 * inside the folder is indented like a connection in one, and dragging a
 * top-level automation onto the folder puts it in. Screenshots of both lists
 * land in screens/automation-folders/ for human review, in the dark and light
 * themes.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const SCENARIO: VisualScenario = {
  populated: true,
  extraFolders: [{ id: "Ops", name: "Ops", parentId: null, isExpanded: false }],
  extraConnections: ["web01", "db01"].map((name) => ({
    id: `Ops/${name}`,
    name,
    folderId: "Ops",
    config: { type: "local", config: { shell: "bash" } },
  })),
  automationData: {
    folders: [
      { id: "af-ops", name: "Ops", parentId: null, isExpanded: false },
      { id: "af-open", name: "Release", parentId: null, isExpanded: true },
    ],
  },
};
const id = (testId: string) => `[data-testid="${testId}"]`;

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("folder-toggle-Ops")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

async function showAutomations(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== "automations") state.setSidebarView("automations");
  });
  await page.locator(id("folder-toggle-af-ops")).waitFor();
  await settle(page);
}

/** How the browser draws a folder row: box, type, chevron, icon and count. */
async function folderLook(row: Locator) {
  return row.evaluate((el) => {
    const s = getComputedStyle(el);
    const svgs = Array.from(el.querySelectorAll("svg")).map((svg) => {
      const r = svg.getBoundingClientRect();
      return [Math.round(r.width), Math.round(r.height)];
    });
    const label = el.querySelector(".connection-tree__label");
    const count = el.querySelector(".connection-tree__count");
    return {
      height: Math.round(el.getBoundingClientRect().height),
      paddingLeft: s.paddingLeft,
      font: [s.fontSize, s.fontWeight, s.color],
      background: s.backgroundColor,
      icons: svgs,
      label: label ? getComputedStyle(label).fontSize : null,
      count: count ? [getComputedStyle(count).color, count.textContent] : null,
    };
  });
}

async function shoot(page: Page, name: string, theme: string, testInfo: TestInfo) {
  const file = join(SCREENS, "automation-folders", `${name}-${theme}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
}

for (const theme of ["dark", "light"] as const) {
  test(`connection and automation folders look the same (${theme})`, async ({ page }, testInfo) => {
    await boot(page, theme);
    const connFolder = page.locator(id("folder-toggle-Ops"));
    const connLook = await folderLook(connFolder);
    await shoot(page, "connections", theme, testInfo);

    await showAutomations(page);
    const autoFolder = page.locator(id("folder-toggle-af-ops"));
    const autoLook = await folderLook(autoFolder);
    // The count differs (two connections, no automations yet): compare the rest.
    expect({ ...autoLook, count: null }).toEqual({ ...connLook, count: null });

    // Drag a top-level automation onto the closed folder: it goes in.
    const row = page.locator(id("automation-item-m-1"));
    const a = (await row.boundingBox())!;
    const b = (await autoFolder.boundingBox())!;
    await page.mouse.move(a.x + 24, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + 24, a.y + a.height / 2 + 12, { steps: 4 });
    await page.mouse.move(b.x + 40, b.y + b.height / 2, { steps: 12 });
    await settle(page);
    await expect(autoFolder).toHaveClass(/ui-row--drop-over/);
    await shoot(page, "automation-drag-into-folder", theme, testInfo);
    await page.mouse.up();
    await settle(page);
    const invoked = await page.evaluate(() => window.__VISUAL_INVOKED__ ?? []);
    expect(invoked).toContain("move_automations_to_folder");
    await expect(page.locator(id("automation-item-m-1"))).toHaveCount(0);
    await expect(autoFolder.locator(id("folder-toggle-af-ops-count"))).toHaveText("1");

    // The open, empty folder says how to fill it, as a connection folder does.
    await expect(page.locator(id("folder-empty-hint-af-open"))).toContainText(
      "Empty — drag automations here"
    );
    // Off the list, so neither a hover nor a tooltip covers the rows. The
    // dropped row is gone into a closed folder, so focus went to the activity
    // bar, as it does for a connection (#7991): its tooltip is not the subject.
    await parkPointer(page);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.waitForTimeout(400);
    await settle(page);
    await shoot(page, "automations", theme, testInfo);
  });
}
