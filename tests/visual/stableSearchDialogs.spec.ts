/**
 * Searchable dialogs keep their search field still while the list narrows
 * (#6973), in the rendered app at the minimum window and the usual one.
 *
 * The keyboard shortcuts overlay, the icon picker and the workspace connection
 * picker are top-anchored modals (`<Modal anchor="top">`): their top edge stays
 * put and only their bottom edge moves as the results shrink. A centred modal
 * re-centred on every keystroke that changed the row count, moving the field
 * the user types into by up to ~250 px.
 *
 * Each check types a query that leaves a few results, then one that leaves
 * none, and asserts the search field's on-screen top never moves by more than
 * 1 px from where it sat over the full list.
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const id = (testId: string) => `[data-testid="${testId}"]`;
const EDITOR = '.connection-editor:not([style*="display: none"])';

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
}

async function topOf(page: Page, field: Locator): Promise<number> {
  await settle(page);
  const box = await field.boundingBox();
  expect(box, "the search field is on screen").not.toBeNull();
  return box!.y;
}

/** Type each query in turn; the field's top stays within 1 px of the full list's. */
async function expectFieldStill(
  page: Page,
  field: Locator,
  queries: { text: string; ready: () => Promise<void> }[]
): Promise<void> {
  const start = await topOf(page, field);
  for (const { text, ready } of queries) {
    await field.fill(text);
    await ready();
    const now = await topOf(page, field);
    expect(Math.abs(now - start), `search field moved after typing “${text}”`).toBeLessThanOrEqual(
      1
    );
  }
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`searchable dialogs keep the search field still at ${size}`, () => {
    test.use({ viewport });

    test("the keyboard shortcuts overlay", async ({ page }) => {
      await boot(page);
      await page.evaluate(() => {
        const state = window.__visual.store.getState() as unknown as Record<
          string,
          (open: boolean) => void
        >;
        state.setShortcutsOverlayOpen(true);
      });
      const overlay = page.locator(id("shortcuts-overlay"));
      await overlay.waitFor();
      await expect(overlay).toHaveClass(/ui-modal--top/);
      const field = overlay.locator(`input${id("shortcuts-overlay-search")}`);
      await expectFieldStill(page, field, [
        {
          text: "ctrl shift w",
          ready: () => expect(page.locator(id("shortcut-row-close-tab"))).toBeVisible(),
        },
        {
          text: "zzzz-nothing",
          ready: () => expect(page.locator(id("shortcuts-overlay-empty"))).toBeVisible(),
        },
      ]);
    });

    test("the icon picker", async ({ page }) => {
      await boot(page);
      await page.evaluate(() => {
        void window.__visual.store.getState().openConnectionEditorTab(null);
      });
      const editor = page.locator(EDITOR);
      await editor.waitFor();
      await editor.getByRole("tab", { name: "Appearance" }).click();
      await page.locator(id("connection-editor-icon-picker")).click();
      const dialog = page.getByRole("dialog", { name: "Choose icon" });
      await dialog.waitFor();
      await expect(dialog).toHaveClass(/ui-modal--top/);
      const field = dialog.locator(`input${id("icon-picker-search")}`);
      await expectFieldStill(page, field, [
        {
          text: "terminal",
          ready: () => expect(dialog.locator(".icon-picker__cell").first()).toBeVisible(),
        },
        {
          text: "zzzz-nothing",
          ready: () => expect(dialog).toContainText("No icons match your search."),
        },
      ]);
    });

    test("the workspace connection picker", async ({ page }) => {
      await boot(page);
      await page.evaluate(() => {
        window.__visual.store.getState().openWorkspaceEditorTab(null);
      });
      await page.locator(id("layout-designer")).waitFor();
      await page.locator(id("layout-leaf-add-tab-0")).click();
      const picker = page.locator(id("connection-picker"));
      await picker.waitFor();
      await expect(picker).toHaveClass(/ui-modal--top/);
      const field = picker.locator(`input${id("connection-picker-search")}`);
      await expectFieldStill(page, field, [
        {
          text: "lab",
          ready: () => expect(picker.getByRole("option").first()).toBeVisible(),
        },
        {
          text: "zzzz-nothing",
          ready: () => expect(picker.locator(id("connection-picker-empty"))).toBeVisible(),
        },
      ]);
    });
  });
}
