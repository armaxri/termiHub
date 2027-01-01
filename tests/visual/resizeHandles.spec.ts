/**
 * One resize handle (#10050), in the rendered app at 800x600: the sidebar's
 * edge, the sidebar sections' separator and a split divider look the same at
 * rest, lit and in thickness, and the sections' separator and the split
 * divider answer to the same keys (arrows, Home, End) and evens out on a
 * double-click. Every handle, the Transfers panel's top edge too, shows the one
 * hint on keyboard focus, naming its double-click, and a double-click on the
 * sidebar's edge puts it back at its default width (#10068).
 *
 * Screenshots land in screens/resize-handles/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { settle } from "./captureKit";
import { MANY_TRANSFERS } from "./harness/failedTransfers";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

/** The shared Tooltip's content. */
const TOOLTIP = ".ui-tooltip__content";

test.use({ viewport: { width: 800, height: 600 } });

/**
 * Boot a two-panel side-by-side split in the dark theme; with `transfers`, the
 * Transfers panel is docked under it with a long queue.
 */
async function bootSplit(page: Page, transfers = false): Promise<void> {
  if (transfers) {
    await page.addInitScript((seeded) => {
      window.__VISUAL_SCENARIO__ = { transfers: seeded };
    }, MANY_TRANSFERS);
  }
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), "dark");
  await page.evaluate(() => {
    const local = { type: "local", config: {} };
    const s = window.__visual.store.getState();
    s.addTab("api", "local", local, { contentType: "terminal" });
    s.splitPanel("horizontal");
    s.addTab("logs", "local", local, { contentType: "terminal" });
  });
  await expect(page.locator('[data-testid^="panel-content-"]')).toHaveCount(2);
  await settle(page);
}

/** The handle's look: its thickness across its axis, background and cursor. */
async function look(handle: Locator) {
  return handle.evaluate((el) => {
    const style = getComputedStyle(el);
    const vertical = el.getAttribute("aria-orientation") === "vertical";
    const rect = el.getBoundingClientRect();
    return {
      thickness: Math.round(vertical ? rect.width : rect.height),
      background: style.backgroundColor,
      cursor: style.cursor,
      outline: style.outlineStyle,
    };
  });
}

/** Focus `handle` by keyboard, so it shows its focus-visible state. */
async function keyboardFocus(page: Page, handle: Locator): Promise<void> {
  await page.keyboard.press("Shift");
  await handle.focus();
  await expect(handle).toBeFocused();
  await settle(page);
}

const value = async (handle: Locator) => Number(await handle.getAttribute("aria-valuenow"));

test("every docked edge wears the same handle (#10050)", async ({ page }) => {
  await bootSplit(page);
  const handles = {
    sidebar: page.getByTestId("sidebar-resize-handle"),
    sections: page.getByTestId("sidebar-outer-separator"),
    split: page.locator(".split-view__resize-handle"),
  };
  for (const handle of Object.values(handles)) {
    await expect(handle).toHaveClass(/(^|\s)resize-handle(\s|$)/);
    await expect(handle).toHaveAttribute("role", "separator");
  }

  const rest = {
    sidebar: await look(handles.sidebar),
    sections: await look(handles.sections),
    split: await look(handles.split),
  };
  expect(rest.sidebar.background, "transparent at rest").toBe("rgba(0, 0, 0, 0)");
  expect(rest.sections).toEqual({ ...rest.sidebar, cursor: "row-resize" });
  expect(rest.split).toEqual(rest.sidebar);
  expect(rest.sidebar.cursor).toBe("col-resize");

  const lit: Record<string, Awaited<ReturnType<typeof look>>> = {};
  for (const [name, handle] of Object.entries(handles)) {
    await keyboardFocus(page, handle);
    lit[name] = await look(handle);
    await page.screenshot({
      path: join(SCREENS, "resize-handles", `${name}-focused--dark--800x600.png`),
    });
  }
  expect(lit.sidebar.background, "lit on keyboard focus").not.toBe("rgba(0, 0, 0, 0)");
  expect(lit.sidebar.outline, "the lit bar is the focus indicator").toBe("none");
  expect(lit.sections.background).toBe(lit.sidebar.background);
  expect(lit.split.background).toBe(lit.sidebar.background);
  expect(lit.sections.outline).toBe("none");
  expect(lit.split.outline).toBe("none");
});

test("the sections' separator and a split divider share the keys and the double-click", async ({
  page,
}) => {
  await bootSplit(page);
  const sections = page.getByTestId("sidebar-outer-separator");
  const split = page.locator(".split-view__resize-handle");

  // Sections: the arrows step 5 % of the pair, Home and End go to the bounds.
  await keyboardFocus(page, sections);
  const start = await value(sections);
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => value(sections)).toBe(start + 5);
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => value(sections)).toBe(start);
  await page.keyboard.press("End");
  await expect.poll(() => value(sections)).toBe(95);
  await page.keyboard.press("Home");
  await expect.poll(() => value(sections)).toBe(5);
  await sections.dblclick();
  await expect.poll(() => value(sections)).toBe(50);

  // The split divider: the same 5 % step and the same Home, End and double-click.
  await keyboardFocus(page, split);
  const splitStart = await value(split);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => value(split)).toBeCloseTo(splitStart + 5, 0);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => value(split)).toBeCloseTo(splitStart, 0);
  await page.keyboard.press("End");
  const max = await value(split);
  expect(max).toBeGreaterThan(splitStart);
  await page.keyboard.press("Home");
  const min = await value(split);
  expect(min).toBeLessThan(splitStart);
  await split.dblclick();
  await expect.poll(() => value(split)).toBeCloseTo(50, 0);
});

test("the sections' separator follows a drag and stops at the bounds", async ({ page }) => {
  await bootSplit(page);
  const sections = page.getByTestId("sidebar-outer-separator");
  const box = (await sections.boundingBox())!;
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, box.y + 60, { steps: 4 });
  await settle(page);
  await expect(sections).toHaveClass(/resize-handle--active/);
  const moved = (await sections.boundingBox())!;
  // The edge stays under the pointer.
  expect(moved.y + moved.height / 2).toBeCloseTo(box.y + 60, -1);
  await page.mouse.move(x, 599, { steps: 4 });
  await page.mouse.up();
  await settle(page);
  expect(await value(sections)).toBe(95);
  await expect(sections).not.toHaveClass(/resize-handle--active/);
});

test("every handle shows the one hint, naming its double-click (#10068)", async ({ page }) => {
  await bootSplit(page, true);
  const handles = {
    sidebar: [page.getByTestId("sidebar-resize-handle"), "double-click to reset."],
    sections: [page.getByTestId("sidebar-outer-separator"), "double-click to even out."],
    split: [page.locator(".split-view__resize-handle"), "double-click to even out."],
    transfers: [
      page.getByTestId("transfer-queue-resize-handle"),
      "double-click to switch between the default and the largest size.",
    ],
  } as const;
  for (const [name, [handle, doubleClick]] of Object.entries(handles)) {
    await keyboardFocus(page, handle);
    const tooltip = page.locator(TOOLTIP);
    await expect(tooltip).toBeVisible();
    // Radix repeats the content in a hidden `role="tooltip"` copy for screen readers.
    await expect(page.getByRole("tooltip")).toHaveText(
      `Drag to resize, ${doubleClick} When focused, the arrow keys resize it.`
    );
    await expect(handle).not.toHaveAttribute("title");
    await settle(page);
    const path = join(SCREENS, "resize-handles", `${name}-hint--dark--800x600.png`);
    await page.screenshot({ path });
    await test.info().attach(`${name} hint`, { path, contentType: "image/png" });
    // Close the hint before the next handle takes focus.
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
  }
});

test("a double-click puts the sidebar's edge back at its default width (#10068)", async ({
  page,
}) => {
  await bootSplit(page);
  const sidebar = page.getByTestId("sidebar-resize-handle");
  await keyboardFocus(page, sidebar);
  const start = await value(sidebar);
  expect(start).toBe(260);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => value(sidebar)).toBe(start + 32);
  await sidebar.dblclick();
  await expect.poll(() => value(sidebar)).toBe(260);
  const width = await page
    .getByTestId("sidebar")
    .evaluate((el) => Math.round(el.getBoundingClientRect().width));
  expect(width).toBe(260);
});
