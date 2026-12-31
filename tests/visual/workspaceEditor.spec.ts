/**
 * The workspace editor (#8544) in the rendered app: each layout tab shows what
 * it opens (its type's or kind's glyph and its connection's name), a deleted
 * connection and a held imported tab are marked, the split containers say
 * "Side by side" / "Stacked", and Save stays on screen at 800x600. Its Add
 * connection picker (#9946) draws the shared pick rows: glyphs, kind names,
 * folders as folder rows, an offline agent's Connect, and a search with no hits.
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

/**
 * Four panels side by side (#9972), with long tab titles beside their
 * connection's name, and one empty panel.
 */
const FOUR_PANEL_WORKSPACE = {
  id: "ws-1",
  name: "Release night",
  tabGroups: [
    {
      name: "Production",
      layout: {
        type: "split",
        direction: "horizontal",
        children: [
          {
            type: "split",
            direction: "horizontal",
            children: [
              {
                type: "leaf",
                tabs: [
                  { connectionRef: "Work/Build Box", title: "build-primary-frankfurt" },
                  { connectionRef: "Work/Build Box", title: "build-secondary-us-east" },
                ],
              },
              {
                type: "leaf",
                tabs: [
                  { title: "deploy-production-cluster", pendingInitialCommand: "make deploy" },
                ],
              },
            ],
          },
          {
            type: "split",
            direction: "horizontal",
            children: [
              {
                type: "leaf",
                tabs: [
                  {
                    kind: "editor",
                    title: "release-notes-draft.md",
                    editor: { filePath: "/tmp/release-notes-draft.md" },
                  },
                ],
              },
              { type: "leaf", tabs: [] },
            ],
          },
        ],
      },
    },
  ],
};

async function openEditor(page: Page, workspace: object = RICH_WORKSPACE): Promise<void> {
  await page.addInitScript((workspace) => {
    window.__VISUAL_SCENARIO__ = { populated: true, answers: { load_workspace: workspace } };
  }, workspace);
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

test("the Add connection picker draws the shared rows (800x600, #9946)", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.store.getState().openWorkspaceEditorTab(null));
  await page.locator(id("layout-designer")).waitFor();
  await page.locator(id("layout-leaf-add-tab-0")).click();
  const picker = page.locator(id("connection-picker"));
  await picker.waitFor();

  // Local shell and every saved connection lead with their glyph; no raw type words.
  const inline = picker.locator(id("connection-picker-inline"));
  await expect(inline.locator(".ui-pick-row__icon svg")).toBeVisible();
  await expect(
    picker.locator(".ui-pick-row__kind", { hasText: /^(inline|local|ssh)$/ })
  ).toHaveCount(0);
  // Folders are the shared folder row: its icon, its rows indented under it.
  const folder = picker.locator(id("connection-picker-folder-Work"));
  await expect(folder.locator(".ui-pick-folder__head svg").first()).toBeVisible();
  const head = (await folder.locator(".ui-pick-folder__head").boundingBox())!;
  const firstChild = (await folder
    .locator(".ui-pick-folder__children > li")
    .first()
    .boundingBox())!;
  expect(firstChild.x).toBeGreaterThan(head.x);
  // The offline agent offers Connect.
  await expect(picker.locator(id("connection-picker-agent-connect-agent-edge"))).toContainText(
    "Connect"
  );

  const shoot = async (name: string) => {
    for (const theme of THEMES) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await page.mouse.move(5, 595);
      await settle(page);
      await page.screenshot({
        path: join(SCREENS, "workspace-editor", `picker-${name}-800x600-${theme}.png`),
      });
    }
  };
  await shoot("folders");

  await picker.locator(id("connection-picker-agent-agent-edge")).scrollIntoViewIfNeeded();
  await shoot("offline-agent");

  // A search with no hits: no Local shell above the empty state.
  await picker.locator(`input${id("connection-picker-search")}`).fill("zzzz-nothing");
  await expect(picker.locator(id("connection-picker-empty"))).toBeVisible();
  await expect(inline).toHaveCount(0);
  await shoot("no-hits");
});

test("the layout designer repairs a deleted connection and fills an empty panel (800x600, #9947)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await openEditor(page);

  // The deleted connection says why under its row, with its fix, without hovering.
  const reason = page.locator(id("layout-tab-2-0-reason"));
  await expect(reason).toContainText("Connection “old db” was deleted. This tab won't open.");
  await expect(page.locator(id("layout-tab-2-0-pick"))).toHaveText("Pick another connection…");
  // Each tab has its move handle.
  await expect(page.locator(id("layout-tab-0-0-grip"))).toBeVisible();

  // A new panel offers Add connection as a button.
  await page.locator(id("layout-leaf-split-h-0")).click();
  const add = page.locator(id("layout-leaf-empty-add-1"));
  await expect(add).toBeVisible();
  await expect(add).toContainText("Add connection");

  // The new panel's button fits inside it, not cut on its border.
  const newPanel = (await page.locator(id("layout-leaf-1")).boundingBox())!;
  const addBox = (await add.boundingBox())!;
  expect(addBox.x + addBox.width).toBeLessThanOrEqual(newPanel.x + newPanel.width + 0.5);

  const shoot = async (name: string) => {
    for (const theme of THEMES) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await page.mouse.move(795, 595);
      await settle(page);
      await page.screenshot({
        path: join(SCREENS, "workspace-editor", `repair-${name}-800x600-${theme}.png`),
      });
    }
  };
  await shoot("empty-panel");
  await page.locator(id("layout-tab-3-0-reason")).scrollIntoViewIfNeeded();
  await shoot("deleted-connection");

  // Pick another connection… opens the Add connection picker.
  await page.locator(id("layout-tab-3-0-pick")).click();
  await expect(page.locator(id("connection-picker"))).toBeVisible();
});

test("a four-panel layout keeps each tab title readable at 800x600 (#9972)", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await openEditor(page, FOUR_PANEL_WORKSPACE);

  const leaves = page.locator('[data-testid^="layout-leaf-"][role="group"]');
  await expect(leaves).toHaveCount(4);

  // Every panel keeps a readable width rather than being squeezed.
  for (let i = 0; i < 4; i++) {
    const box = (await page.locator(id(`layout-leaf-${i}`)).boundingBox())!;
    expect(box.width, `panel ${i}`).toBeGreaterThanOrEqual(140);
  }

  // The layout area scrolls sideways instead; the editor page itself does not.
  const canvas = page.locator(id("layout-canvas"));
  const overflow = await canvas.evaluate((el) => ({
    scroll: el.scrollWidth,
    client: el.clientWidth,
    style: getComputedStyle(el).overflowX,
  }));
  expect(overflow.style).toBe("auto");
  const pageOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(pageOverflow).toBeLessThanOrEqual(0);

  // Each title shows at least its first ten characters: the connection's
  // name steps back first in a narrow panel, and a cut title keeps its start.
  for (const tab of ["layout-tab-0-0", "layout-tab-0-1", "layout-tab-1-0", "layout-tab-2-0"]) {
    const name = page.locator(`${id(tab)} .layout-tab__name`);
    const shown = await name.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const head = el.querySelector(".ui-truncate__head") ?? el;
      const headBox = head.getBoundingClientRect();
      const right = Math.min(box.right, headBox.right);
      const range = document.createRange();
      const walker = document.createTreeWalker(head, NodeFilter.SHOW_TEXT);
      let start = "";
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const text = node.textContent ?? "";
        for (let i = 0; i < text.length; i++) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          if (range.getBoundingClientRect().right > right + 0.5) return start;
          start += text[i];
        }
      }
      return start;
    });
    expect(shown.length, `${tab} shows "${shown}"`).toBeGreaterThanOrEqual(10);
  }
  // The muted connection name has stepped back for the title.
  await expect(page.locator(`${id("layout-tab-0-0")} .layout-tab__detail`)).toBeHidden();

  // No header button and no Add connection wraps onto a second line.
  const add = page.locator(id("layout-leaf-empty-add-3"));
  await expect(add).toBeVisible();
  const addBox = (await add.boundingBox())!;
  const addLine = await add.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || 0);
  expect(addBox.height).toBeLessThanOrEqual(Math.max(addLine * 1.5, 32));
  const addPanel = (await page.locator(id("layout-leaf-3")).boundingBox())!;
  expect(addBox.x + addBox.width).toBeLessThanOrEqual(addPanel.x + addPanel.width + 0.5);
  for (let i = 0; i < 4; i++) {
    // One row: every button's middle lies within the first one's height.
    const boxes = await page
      .locator(`${id(`layout-leaf-${i}`)} .layout-leaf__header button`)
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
    for (const box of boxes) {
      const middle = box.top + box.height / 2;
      expect(middle, `panel ${i} header`).toBeGreaterThan(boxes[0].top);
      expect(middle, `panel ${i} header`).toBeLessThan(boxes[0].bottom);
    }
  }

  const shoot = async (name: string) => {
    for (const theme of ["dark", "light"] as const) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await page.mouse.move(795, 595);
      await settle(page);
      await page.screenshot({
        path: join(SCREENS, "workspace-editor", `four-panels-${name}-800x600-${theme}.png`),
      });
    }
  };
  await shoot("start");
  await canvas.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
  await shoot("scrolled");
});
