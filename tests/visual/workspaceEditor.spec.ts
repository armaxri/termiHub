/**
 * The workspace editor (#8544) in the rendered app: each layout tab shows what
 * it opens (its type's or kind's glyph and its connection's name), a deleted
 * connection and a held imported tab are marked, the split containers say
 * "Side by side" / "Stacked", and Save stays on screen at 800x600.
 * Shots land in `test-results/screens/workspace-editor/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { expectStatusRow } from "./footStatusRow";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const id = (testId: string) => `[data-testid="${testId}"]`;

/** A workspace with an SSH tab, a deleted connection, a file and a held command. */
const RICH_WORKSPACE = {
  id: "ws-1",
  name: "Release night",
  tabGroups: [
    {
      name: "Production",
      layout: {
        type: "split",
        direction: "horizontal",
        children: [
          { type: "leaf", tabs: [{ connectionRef: "Work/Build Box", title: "build" }] },
          {
            type: "split",
            direction: "vertical",
            children: [
              { type: "leaf", tabs: [{ title: "deploy", pendingInitialCommand: "make deploy" }] },
              {
                type: "leaf",
                tabs: [
                  { connectionRef: "Gone/old db", title: "old db" },
                  { kind: "editor", title: "notes.md", editor: { filePath: "/tmp/notes.md" } },
                ],
              },
            ],
          },
        ],
      },
    },
  ],
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function openEditor(page: Page): Promise<void> {
  await page.addInitScript((workspace) => {
    window.__VISUAL_SCENARIO__ = { populated: true, answers: { load_workspace: workspace } };
  }, RICH_WORKSPACE);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.store.getState().openWorkspaceEditorTab("ws-1"));
  await page.locator(id("layout-designer")).waitFor();
}

const THEMES = ["dark", "light", "high-contrast-dark"] as const;

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`the workspace editor shows what each tab opens (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openEditor(page);

    // Each tab shows its glyph; the SSH tab its type's and its connection's name.
    await expect(page.locator(id("layout-tab-0-0-glyph"))).toHaveAttribute(
      "data-icon",
      "square-terminal"
    );
    await expect(page.locator(id("layout-tab-0-0"))).toContainText("Build Box");
    await expect(page.locator(id("layout-tab-2-1-glyph"))).toBeVisible();
    // The deleted connection and the held tab are marked.
    await expect(page.locator(id("layout-tab-2-0-gone"))).toBeVisible();
    await expect(page.locator(id("layout-tab-1-0-held"))).toBeVisible();
    // Plain words, sentence case.
    await expect(page.locator(id("layout-split-horizontal")).first()).toContainText("Side by side");
    await expect(page.locator(id("layout-split-vertical"))).toContainText("Stacked");

    // A stacked panel shows its last tab whole: not cut on its border.
    const panel = (await page.locator(id("layout-leaf-2")).boundingBox())!;
    const lastTab = (await page.locator(id("layout-tab-2-1")).boundingBox())!;
    expect(lastTab.y + lastTab.height).toBeLessThanOrEqual(panel.y + panel.height + 0.5);

    // Save and Cancel are on screen without scrolling.
    for (const button of ["workspace-save-btn", "workspace-cancel-btn"]) {
      const box = (await page.locator(id(button)).boundingBox())!;
      expect(box.y + box.height, button).toBeLessThanOrEqual(viewport.height);
      await expect(page.locator(id(button))).toBeInViewport();
    }

    for (const theme of THEMES) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await page.mouse.move(viewport.width - 5, viewport.height - 5);
      await settle(page);
      await page.screenshot({
        path: join(SCREENS, "workspace-editor", `editor-${size}-${theme}.png`),
      });
    }

    // Scrolled to the settings, Save is still there.
    await page.locator(id("workspace-settings-section")).scrollIntoViewIfNeeded();
    await expect(page.locator(id("workspace-save-btn"))).toBeInViewport();
  });

  test(`the workspace editor says what Save still needs above its actions (${size})`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await openEditor(page);
    await page.locator(id("workspace-name-input")).fill("");
    await page.locator(id("workspace-save-btn")).click({ force: true });
    // #9713: one full-width row above the actions, with the info icon.
    await expect(page.locator(id("workspace-editor-note"))).toContainText(
      "Not saved. Still needed"
    );
    await expectStatusRow(page, id("workspace-editor-actions"), id("workspace-editor-note"));
    await expect(
      page.locator(id("workspace-editor-still-needed")).locator(".ui-inline-status__icon")
    ).toBeVisible();
    for (const theme of THEMES) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await page.mouse.move(viewport.width - 5, viewport.height - 5);
      await settle(page);
      await page.screenshot({
        path: join(SCREENS, "workspace-editor", `editor-still-needed-${size}-${theme}.png`),
      });
    }
  });
}
