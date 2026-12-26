/**
 * Launching a workspace over unsaved work (#8542), in the rendered app: the
 * confirm rises for an unsaved editor alone, names the file and the sessions
 * that end, and offers "Save layout first…" beside Launch and Cancel on one
 * row. Cancel keeps the editor and its unsaved mark.
 *
 * Screenshots land in `test-results/screens/workspace-launch/`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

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

/**
 * Boot with the populated workspaces, an unsaved "notes.md" editor and, with
 * `shells`, that many local terminals. Returns the editor's tab id.
 */
async function bootUnsaved(page: Page, shells: number): Promise<string> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((count) => {
    const store = window.__visual.store;
    for (let i = 0; i < count; i++) {
      store
        .getState()
        .addTab(
          `shell ${i + 1}`,
          "local",
          { type: "local", config: {} },
          { contentType: "terminal" }
        );
    }
    store.getState().openScratchEditorTab("notes.md", "notes.md", "draft");
  }, shells);
  const editor = page.locator("[role=tab][aria-selected=true]");
  await editor.waitFor();
  const editorId = ((await editor.getAttribute("data-testid")) ?? "").replace(/^tab-/, "");
  await page.evaluate(
    (tabId) => window.__visual.store.getState().setEditorDirty(tabId, true),
    editorId
  );
  await expect(page.locator(id(`tab-unsaved-${editorId}`))).toBeVisible();
  return editorId;
}

/** Ask to launch "sshtest" through the one guarded entry point. */
async function requestLaunch(page: Page): Promise<Locator> {
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      requestLaunchWorkspace(id: string): void;
    };
    state.requestLaunchWorkspace("ws-2");
  });
  const dialog = page.locator(id("confirm-launch-workspace-dialog"));
  await dialog.waitFor();
  await settle(page);
  return dialog;
}

/**
 * Cancel, Save layout first…, Launch and Save all and launch keep their labels
 * on one line, in one row; with `newWindow`, "Open in new window" too (#9152).
 */
async function expectOneRow(page: Page, width: number, newWindow = false): Promise<void> {
  const buttons: Locator[] = [
    page.locator(id("confirm-launch-workspace-cancel")),
    page.locator(id("confirm-launch-workspace-save-layout")),
    ...(newWindow ? [page.locator(id("confirm-launch-workspace-new-window"))] : []),
    page.locator(id("confirm-launch-workspace-alternate")),
    page.locator(id("confirm-launch-workspace-confirm")),
  ];
  const lineHeight = (await buttons[0].boundingBox())!.height;
  for (const button of buttons) {
    const clipped = await button.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(clipped).toBe(false);
    expect(Math.abs((await button.boundingBox())!.height - lineHeight)).toBeLessThanOrEqual(1);
  }
  const tops = await Promise.all(buttons.map(async (b) => (await b.boundingBox())!.y));
  for (const top of tops) expect(Math.abs(top - tops[0])).toBeLessThanOrEqual(1);
  const box = (await page.locator(".ui-modal").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
}

for (const [width, height] of [
  [1280, 800],
  [800, 600],
] as const) {
  test.describe(`launching over unsaved work (#8542) at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("an unsaved editor alone asks first and names the file", async ({ page }) => {
      const editorId = await bootUnsaved(page, 0);
      const dialog = await requestLaunch(page);

      await expect(dialog).toContainText("Discard unsaved changes?");
      await expect(dialog).toContainText(
        "Launching “sshtest” replaces your current layout and loses what's marked below."
      );
      // The shared loss list names the editor, with its own Save (#9148).
      await expect(page.locator(id("close-loss-editor-row"))).toContainText("notes.md");
      await expect(page.locator(id("close-loss-save"))).toHaveCount(1);
      await expect(page.locator(id("confirm-launch-workspace-save-layout"))).toHaveText(
        "Save layout first…"
      );
      await expect(page.locator(id("confirm-launch-workspace-alternate"))).toHaveText("Launch");
      await expect(page.locator(id("confirm-launch-workspace-confirm"))).toHaveText(
        "Save all and launch"
      );
      // Nothing ends here either way: opening it in a new window is a choice too (#9152).
      await expect(page.locator(id("confirm-launch-workspace-new-window"))).toHaveText(
        "Open in new window"
      );
      await expectOneRow(page, width, true);
      for (const theme of ["dark", "light"] as const) {
        await page.evaluate((t) => window.__visual.applyTheme(t), theme);
        await settle(page);
        await page.screenshot({
          path: join(SCREENS, "workspace-launch", `unsaved--${width}x${height}--${theme}.png`),
        });
      }

      // Cancel discards nothing: the editor stays, still unsaved.
      await page.locator(id("confirm-launch-workspace-cancel")).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(id(`tab-unsaved-${editorId}`))).toBeVisible();
    });

    test("live sessions and an unsaved editor are both named", async ({ page }) => {
      await bootUnsaved(page, 2);
      const dialog = await requestLaunch(page);

      await expect(dialog).toContainText("End sessions and discard changes?");
      await expect(page.locator(id("close-loss-session-row"))).toHaveCount(2);
      await expect(page.locator(id("close-loss-editor-row"))).toContainText("notes.md");
      // Sessions would end: "Open in new window" keeps them and is the primary,
      // replacing the layout the red choice beside it (#9152).
      await expect(page.locator(id("confirm-launch-workspace-confirm"))).toHaveText(
        "Open in new window"
      );
      await expect(page.locator(id("confirm-launch-workspace-alternate"))).toHaveText(
        "Save all and launch"
      );
      await expectOneRow(page, width);
      await page.evaluate(() => window.__visual.applyTheme("dark"));
      await settle(page);
      await page.screenshot({
        path: join(SCREENS, "workspace-launch", `sessions-and-unsaved--${width}x${height}.png`),
      });
    });
  });
}
