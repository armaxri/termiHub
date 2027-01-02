/**
 * The active workspace (#6523) in the rendered app: its sidebar row, the
 * shared tree row (#8114), is marked ("Active", `aria-current`), the status bar names it with the
 * settings it overrides, and the toolbar offers "Update" beside "Save as new".
 * Gallery state "workspace active": shots land in
 * `test-results/screens/active-workspace/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { busyRestRows, selectedRestRows } from "./sharedRowAudit";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const id = (testId: string) => `[data-testid="${testId}"]`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot with `ws-2` ("sshtest") active, overriding the font size, on the Workspaces view. */
async function openWithActiveWorkspace(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = {
      populated: true,
      answers: {
        get_active_workspace: { id: "ws-2", name: "sshtest", settings: { fontSize: 15 } },
      },
    };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== "workspaces") state.setSidebarView("workspaces");
  });
  await page.locator(id("workspace-list")).waitFor();
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`the active workspace is marked and named (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openWithActiveWorkspace(page);

    // Only the active row is marked.
    const active = page.locator(id("workspace-item-ws-2"));
    await expect(active).toHaveAttribute("aria-current", "true");
    await expect(page.locator(id("workspace-item-ws-1"))).not.toHaveAttribute("aria-current");
    const marker = page.locator(id("workspace-active-ws-2"));
    await expect(marker).toBeVisible();
    await expect(marker).toHaveText("Active");
    await expect(page.locator(id("workspace-active-ws-1"))).toHaveCount(0);
    // #8143: the Active mark is the only highlight; no row is selected at rest.
    expect.soft(await page.evaluate(selectedRestRows, undefined)).toEqual([]);

    // The marker sits inside its row, after the whole name, and is not cut.
    const rowBox = (await active.boundingBox())!;
    const markerBox = (await marker.boundingBox())!;
    const nameBox = (await page.locator(id("workspace-name-ws-2")).boundingBox())!;
    expect(markerBox.x + markerBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
    expect(markerBox.x).toBeGreaterThanOrEqual(nameBox.x + nameBox.width - 0.5);
    expect(
      await marker.evaluate((el) => el.scrollWidth <= Math.ceil(el.getBoundingClientRect().width))
    ).toBe(true);

    // "Active" is a marker, not a second selection style (#7905): no accent
    // bar on the row's leading edge.
    const shadow = await active.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(shadow).not.toMatch(/inset/);

    // The status bar names it, with what it overrides (at the wide window the
    // whole item fits; at the minimum one it may shorten or fold into "+N").
    const status = page.locator(id("workspace-status"));
    if (viewport.width >= 1280) {
      await expect(status).toBeVisible();
      await expect(status).toContainText("sshtest");
      await expect(status).toContainText("overrides font size");
    } else {
      await expect(status).toHaveCount(1);
    }

    for (const theme of ["dark", "light"] as const) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await parkPointer(page);
      await settle(page);
      // Every workspace row at rest is a Connections row (#8114).
      expect.soft(await page.evaluate(busyRestRows, undefined), theme).toEqual([]);
      await page.locator(id("workspace-sidebar")).screenshot({
        path: join(SCREENS, "active-workspace", `sidebar-${size}-${theme}.png`),
      });
      await page.locator(id("status-bar")).screenshot({
        path: join(SCREENS, "active-workspace", `status-bar-${size}-${theme}.png`),
      });
    }
  });
}

// "Save as new workspace" saves a new workspace only (#9417): no Update, empty fields.
test("Save as new workspace opens a save-as-new dialog (1280x800)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWithActiveWorkspace(page);
  // An empty window has no layout to save (#9152): open a tab first.
  await page.evaluate(() =>
    window.__visual.store
      .getState()
      .addTab("shell", "local", { type: "local", config: {} }, { contentType: "terminal" })
  );
  // A narrow sidebar folds the save actions into the "⋯" menu.
  const save = page.locator(id("workspace-save-current-btn"));
  if (!(await save.isVisible())) {
    await page.getByRole("button", { name: "More workspace actions" }).click();
    await page.getByRole("menu").waitFor();
  }
  await expect(page.locator(id("workspace-update-active-btn"))).toContainText("Update “sshtest”");
  await save.click();
  const dialog = page.locator(id("save-workspace-dialog"));
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Save as new workspace");
  await expect(page.locator(id("save-workspace-update"))).toHaveCount(0);
  await expect(page.locator(id("save-workspace-description"))).toHaveValue("");
  await expect(page.locator(id("save-workspace-confirm"))).toHaveText("Save");
  // #9802: with no name, the footer says why Save is off.
  await expect(page.locator(id("save-workspace-still-needed"))).toHaveText("Still needed: a name");
  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await dialog.screenshot({
      path: join(SCREENS, "active-workspace", `save-dialog-${theme}.png`),
    });
  }
});

// #9802: a taken name warns under Name before Save; the small window keeps it readable.
test("the save dialog warns about a taken name before Save (800x600)", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await openWithActiveWorkspace(page);
  await page.evaluate(() =>
    window.__visual.store
      .getState()
      .addTab("shell", "local", { type: "local", config: {} }, { contentType: "terminal" })
  );
  const save = page.locator(id("workspace-save-current-btn"));
  if (!(await save.isVisible())) {
    await page.getByRole("button", { name: "More workspace actions" }).click();
    await page.getByRole("menu").waitFor();
  }
  await save.click();
  const dialog = page.locator(id("save-workspace-dialog"));
  await expect(dialog).toBeVisible();
  await page.locator(id("save-workspace-name")).fill("Test");
  await expect(page.locator(id("save-workspace-name-taken"))).toHaveText(
    "A workspace named “Test” exists. Saving will ask to replace it."
  );
  await expect(page.locator(id("save-workspace-still-needed"))).toHaveCount(0);
  await expect(page.locator(id("save-workspace-confirm"))).toBeEnabled();
  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await dialog.screenshot({
      path: join(SCREENS, "active-workspace", `save-dialog-name-taken-800x600-${theme}.png`),
    });
  }
});

/**
 * Leaving the active workspace (#8543): the active row's menu offers "Leave
 * workspace" after its own actions (Show tabs, not Launch, #9152), the status-bar item opens a menu with "Show
 * workspaces", "Update <name>" (#8956) and "Leave workspace", and leaving drops the Active mark and the
 * status item while the tabs stay. Leaving closes nothing, so it never asks.
 */
test("the active workspace can be left from its row and the status bar (1280x800)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWithActiveWorkspace(page);
  await page.evaluate(() =>
    window.__visual.store
      .getState()
      .addTab("shell", "local", { type: "local", config: {} }, { contentType: "terminal" })
  );
  const tabs = page.locator("[role=tab]");
  const tabCount = await tabs.count();
  expect(tabCount).toBeGreaterThan(0);

  // The row menu: the active row shows its tabs instead of launching again,
  // opens in a new window or reverts to saved (#9152), then Leave workspace.
  await page.locator(id("workspace-item-ws-2")).click({ button: "right" });
  const leaveRow = page.locator(id("workspace-menu-leave-ws-2"));
  await expect(leaveRow).toBeVisible();
  const items = page.getByRole("menuitem");
  await expect(items.nth(0)).toContainText("Show tabs");
  await expect(items.nth(1)).toHaveText("Open in new window");
  await expect(items.nth(2)).toHaveText("Revert to saved…");
  await expect(items.nth(3)).toHaveText("Leave workspace");
  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await page.getByRole("menu").screenshot({
      path: join(SCREENS, "active-workspace", `row-menu-leave-${theme}.png`),
    });
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // The status-bar menu: Show workspaces, Update (#8956), Leave workspace.
  await page.locator(id("workspace-status")).click();
  const statusMenu = page.locator(id("workspace-status-menu"));
  await expect(statusMenu).toBeVisible();
  await expect(statusMenu.getByRole("menuitem")).toHaveText([
    "Show workspaces",
    "Update “sshtest”",
    "Leave workspace",
  ]);
  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await statusMenu.screenshot({
      path: join(SCREENS, "active-workspace", `status-menu-${theme}.png`),
    });
  }

  // The backend clears the active workspace once asked to.
  await page.evaluate(() => {
    window.__VISUAL_SCENARIO__!.answers!.get_active_workspace = null;
  });
  await page.locator(id("workspace-status-leave")).click();
  await expect(page.locator(id("workspace-status"))).toHaveCount(0);
  await expect(page.locator(id("workspace-active-ws-2"))).toHaveCount(0);
  await expect(page.locator(id("workspace-item-ws-2"))).not.toHaveAttribute("aria-current");
  // No confirm: nothing closes, the tabs stay. Leaving re-applies the global theme.
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(tabs).toHaveCount(tabCount);
  await page.locator(id("workspace-sidebar")).screenshot({
    path: join(SCREENS, "active-workspace", "sidebar-after-leave.png"),
  });
});

/**
 * A launch on its way (#9276): only the launching row carries the shared
 * on-its-way mark ("Launching" with its spinner) and `aria-busy`, the other
 * rows keep their name alone, and the status bar's workspace item reads
 * "Launching “X”…" in place of the old active workspace.
 */
for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`a launching workspace is marked and the status bar says so (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openWithActiveWorkspace(page);
    await page.evaluate(() =>
      (window.__visual.store as unknown as { setState(partial: unknown): void }).setState({
        launchingWorkspaceId: "ws-1",
      })
    );

    const launching = page.locator(id("workspace-item-ws-1"));
    const mark = page.locator(id("workspace-launching-ws-1"));
    await expect(mark).toBeVisible();
    await expect(mark).toHaveText("Launching");
    await expect(mark.locator(".ui-spinner")).toHaveCount(1);
    await expect(launching).toHaveAttribute("aria-busy", "true");
    // Only the launching row: the other one keeps its own mark and no spinner.
    await expect(page.locator(id("workspace-item-ws-2"))).not.toHaveAttribute("aria-busy");
    await expect(page.locator(".tree-list-row .ui-spinner")).toHaveCount(1);
    // The mark sits inside its row, after the name, and is not cut.
    const rowBox = (await launching.boundingBox())!;
    const markBox = (await mark.boundingBox())!;
    expect(markBox.x + markBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
    expect(
      await mark.evaluate((el) => el.scrollWidth <= Math.ceil(el.getBoundingClientRect().width))
    ).toBe(true);

    const status = page.locator(id("workspace-status-launching"));
    await expect(page.locator(id("workspace-status"))).toHaveCount(0);
    if (viewport.width >= 1280) {
      await expect(status).toBeVisible();
      await expect(status).toHaveText(/Launching “.+”…/);
    } else {
      await expect(status).toHaveCount(1);
    }

    for (const theme of ["dark", "light"] as const) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await parkPointer(page);
      await settle(page);
      await page.locator(id("workspace-sidebar")).screenshot({
        path: join(SCREENS, "active-workspace", `launching-sidebar-${size}-${theme}.png`),
      });
      await page.locator(id("status-bar")).screenshot({
        path: join(SCREENS, "active-workspace", `launching-status-bar-${size}-${theme}.png`),
      });
    }
  });
}

/**
 * Workspace folders (#9419): the list draws its folders with the one folder
 * tree's rows, a workspace inside indented under its folder, and a closed
 * folder holding the active workspace carries the shared "contains the
 * active" cue. Shots: `active-workspace/folders-*`.
 */
test("the workspaces list shows its folders (1280x800)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = {
      populated: true,
      answers: {
        get_active_workspace: { id: "ws-2", name: "sshtest" },
        get_workspaces: [
          { id: "ws-1", name: "acme-prod", connectionCount: 3, folderId: "f-acme" },
          { id: "ws-2", name: "sshtest", connectionCount: 1, folderId: "f-lab" },
          { id: "ws-3", name: "home", connectionCount: 2 },
        ],
        list_workspace_folders: [
          { id: "f-acme", name: "Acme", parentId: null, isExpanded: true },
          { id: "f-lab", name: "Lab", parentId: null, isExpanded: false },
          { id: "f-empty", name: "Beta", parentId: null, isExpanded: true },
        ],
      },
    };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== "workspaces") state.setSidebarView("workspaces");
  });
  await page.locator(id("workspace-list")).waitFor();

  const acme = page.locator(id("workspace-folder-toggle-f-acme"));
  await expect(acme).toHaveAttribute("aria-expanded", "true");
  // The workspace inside sits one level under its folder, indented further.
  const inside = page.locator(id("workspace-item-ws-1"));
  await expect(inside).toHaveAttribute("aria-level", "2");
  const top = page.locator(id("workspace-item-ws-3"));
  await expect(top).toHaveAttribute("aria-level", "1");
  const insideName = (await page.locator(id("workspace-name-ws-1")).boundingBox())!;
  const topName = (await page.locator(id("workspace-name-ws-3")).boundingBox())!;
  expect(insideName.x).toBeGreaterThan(topName.x);
  // The closed folder holding the active workspace carries the shared cue.
  const lab = page.locator(id("workspace-folder-toggle-f-lab"));
  await expect(lab).toHaveAttribute("aria-expanded", "false");
  await expect(lab).toHaveClass(/connection-tree__folder--contains-active/);
  // An empty open folder says how to fill it.
  await expect(page.locator(id("folder-empty-hint-f-empty"))).toBeVisible();

  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await parkPointer(page);
    await settle(page);
    expect.soft(await page.evaluate(busyRestRows, undefined), theme).toEqual([]);
    await page.locator(id("workspace-sidebar")).screenshot({
      path: join(SCREENS, "active-workspace", `folders-${theme}.png`),
    });
  }

  // The row menu offers the shared "Move to folder ▸".
  await top.click({ button: "right" });
  await expect(page.locator(id("workspace-menu-move-folder-ws-3"))).toBeVisible();
  await page.keyboard.press("Escape");
});
