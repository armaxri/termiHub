/**
 * #8722: while the interface size is not 100 %, menus, popovers and tooltips
 * open next to their trigger and stay inside the window. The interface size is
 * CSS zoom on <html>; floating-ui placed each surface right but the zoom scaled
 * its translate again, so a status-bar menu ran off the bottom of the window.
 *
 * Checked at 100 %, 110 %, 125 % and 150 % in a 1280x800 window: a status-bar
 * dropdown (opens upward), a tab's context menu (opens at the pointer) and the
 * Interface size chip's tooltip (opens upward).
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts zoomedMenuPosition --workers=1`.
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import { boot, id, settle } from "./captureKit";

const WINDOW = { width: 1280, height: 800 };
const ZOOMS = [1, 1.1, 1.25, 1.5] as const;
/** Slack for subpixel rounding and the surfaces' side offsets, at 100 %. */
const ANCHOR_SLACK = 12;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function box(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox();
  expect(b, "the element is laid out").not.toBeNull();
  return b!;
}

function expectInsideWindow(b: Box, what: string): void {
  expect(b.x, `${what}: left edge inside the window`).toBeGreaterThanOrEqual(-0.5);
  expect(b.y, `${what}: top edge inside the window`).toBeGreaterThanOrEqual(-0.5);
  expect(b.x + b.width, `${what}: right edge inside the window`).toBeLessThanOrEqual(
    WINDOW.width + 0.5
  );
  expect(b.y + b.height, `${what}: bottom edge inside the window`).toBeLessThanOrEqual(
    WINDOW.height + 0.5
  );
}

/** A surface opened above `trigger`: its bottom sits just over the trigger's top. */
function expectAbove(surface: Box, trigger: Box, what: string, slack: number): void {
  const gap = trigger.y - (surface.y + surface.height);
  expect(gap, `${what}: bottom edge just above the trigger`).toBeGreaterThanOrEqual(-1);
  expect(gap, `${what}: bottom edge just above the trigger`).toBeLessThanOrEqual(slack);
  expect(surface.x, `${what}: overlaps the trigger horizontally`).toBeLessThanOrEqual(
    trigger.x + trigger.width
  );
  expect(surface.x + surface.width, `${what}: overlaps the trigger horizontally`).toBeGreaterThan(
    trigger.x
  );
}

async function setZoom(page: Page, zoom: number): Promise<void> {
  await page.evaluate((z) => window.__visual.store.setState({ zoomLevel: z } as never), zoom);
  await settle(page);
}

/** An editor's status, so the bar shows its encoding menu (#8667). */
async function showEditorStatus(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__visual.store.getState().setEditorStatus({
      line: 1,
      column: 1,
      language: "plaintext",
      availableLanguages: [{ id: "plaintext", name: "Plain Text" }],
      eol: "LF",
      tabSize: 4,
      insertSpaces: true,
      encoding: "UTF-8",
      encodingEditable: true,
      mixedEol: false,
      fileName: "notes.txt",
    } as never);
  });
  // Zoomed, the item may sit behind "N more", so it is in the page, not always shown.
  await expect(page.locator(id("status-bar-encoding"))).toBeAttached();
  await settle(page);
}

test.use({ viewport: WINDOW });

for (const zoom of ZOOMS) {
  const percent = Math.round(zoom * 100);

  test(`a status-bar menu opens above its item at ${percent} %`, async ({ page }) => {
    await boot(page, {}, "dark");
    await setZoom(page, zoom);
    await showEditorStatus(page);
    const slack = ANCHOR_SLACK * zoom;

    const trigger = page.locator(id("status-bar-encoding"));
    if (!(await trigger.isVisible())) {
      // Zoomed, the bar has less room: the item sits behind "N more" (#6415),
      // whose panel opens above it.
      const more = page.locator(id("status-bar-overflow"));
      await more.click();
      const panel = page.locator(id("status-bar-overflow-panel"));
      await expect(panel).toHaveAttribute("data-open", "true");
      await settle(page);
      const panelBox = await box(panel);
      expectInsideWindow(panelBox, "overflow panel");
      expectAbove(panelBox, await box(more), "overflow panel", slack);
    }
    await expect(trigger).toBeVisible();
    await trigger.click();
    const menu = page.locator(".ui-menu__content[role=menu]").first();
    await expect(menu).toBeVisible();
    await settle(page);

    const menuBox = await box(menu);
    expectInsideWindow(menuBox, "encoding menu");
    expectAbove(menuBox, await box(trigger), "encoding menu", slack);
  });

  test(`a tab's context menu opens at the pointer at ${percent} %`, async ({ page }) => {
    await boot(page, {}, "dark");
    const tabId = await page.evaluate(
      () =>
        window.__visual.store
          .getState()
          .addTab(
            "shell",
            "local",
            { type: "local", config: {} },
            { contentType: "terminal" }
          ) as string
    );
    await setZoom(page, zoom);

    const tab = page.locator(id(`tab-${tabId}`));
    const tabBox = await box(tab);
    const point = { x: tabBox.x + tabBox.width / 2, y: tabBox.y + tabBox.height / 2 };
    await page.mouse.click(point.x, point.y, { button: "right" });
    const menu = page.locator(".ui-menu__content[role=menu]").first();
    await expect(page.locator(id("tab-context-close"))).toBeVisible();
    await settle(page);

    const menuBox = await box(menu);
    expectInsideWindow(menuBox, "tab menu");
    // Radix opens a context menu with its top-left corner at the pointer.
    expect(Math.abs(menuBox.x - point.x), "tab menu: left edge at the pointer").toBeLessThan(
      ANCHOR_SLACK
    );
    expect(Math.abs(menuBox.y - point.y), "tab menu: top edge at the pointer").toBeLessThan(
      ANCHOR_SLACK
    );
  });

  if (zoom !== 1) {
    test(`the Interface size tooltip opens above its chip at ${percent} %`, async ({ page }) => {
      await boot(page, {}, "dark");
      await setZoom(page, zoom);

      const chip = page.locator(id("interface-size-status"));
      await chip.hover();
      const tip = page.locator(".ui-tooltip__content").first();
      await expect(tip).toBeVisible();
      await settle(page);

      const tipBox = await box(tip);
      expectInsideWindow(tipBox, "interface size tooltip");
      expectAbove(tipBox, await box(chip), "interface size tooltip", ANCHOR_SLACK * zoom);
    });
  }
}
