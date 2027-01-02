/**
 * Park the pointer where nothing reacts to it (#10079).
 *
 * `page.mouse.move(0, 0)` used to be the way to "move the pointer away", but
 * (0, 0) is the activity bar's Connections button: the pointer hovered it and
 * its "Connections" tooltip showed in the capture. The bottom-right corner is
 * the notifications bell (#10091). The lint config now rejects a move to a
 * fixed spot or into the bottom-right corner in the visual specs.
 *
 * `parkPointer` looks for a spot with no hover target instead: the middle of
 * the status bar first (its items sit at the two ends), then the rest of the
 * status bar row, then a grid over the whole window. A spot counts as free when
 * the element there is not inside anything interactive, has no `title`, and
 * shows the default cursor. Then it closes any hover tooltip left open and
 * waits until none shows.
 *
 * This module must not register tests.
 */

import { expect, type Page } from "@playwright/test";

/** Move the pointer to a spot with no hover target and wait until no tooltip shows. */
export async function parkPointer(page: Page): Promise<void> {
  const size = page.viewportSize() ?? { width: 800, height: 600 };
  const spot = await page.evaluate(findFreeSpot, size);
  if (spot === null) {
    throw new Error(`parkPointer: no spot without a hover target in ${size.width}x${size.height}`);
  }
  await page.mouse.move(spot.x, spot.y);
  // A disabled trigger gets no pointerleave, so its tooltip stays after the
  // pointer left (#10079). Close it the way another tooltip opening would: the
  // old move to (0, 0) did that by opening the Connections tooltip instead.
  // A tooltip whose open delay was already running when the pointer left can
  // still open after the first close, so close again until none shows.
  await expect(async () => {
    await page.evaluate(() => document.dispatchEvent(new CustomEvent("tooltip.open")));
    await expect(page.locator(".ui-tooltip__content")).toHaveCount(0, { timeout: 500 });
  }).toPass({ timeout: 5000 });
}

/** Runs in the page: the first candidate spot where nothing reacts to the pointer. */
function findFreeSpot(size: { width: number; height: number }): { x: number; y: number } | null {
  const HOVER_TARGET = [
    "button",
    "a[href]",
    "input",
    "select",
    "textarea",
    "label",
    "summary",
    "[title]",
    "[tabindex]",
    "[draggable='true']",
    "[contenteditable='true']",
    "[role=button]",
    "[role=link]",
    "[role=tab]",
    "[role=menuitem]",
    "[role=menuitemradio]",
    "[role=menuitemcheckbox]",
    "[role=option]",
    "[role=treeitem]",
    "[role=row]",
    "[role=gridcell]",
    "[role=separator]",
    "[role=slider]",
    "[data-radix-popper-content-wrapper]",
    "[data-sonner-toast]",
    ".xterm",
  ].join(",");

  const free = (x: number, y: number): boolean => {
    const el = document.elementFromPoint(x, y);
    if (el === null) return false;
    if (el.closest(HOVER_TARGET) !== null) return false;
    const cursor = getComputedStyle(el).cursor;
    return cursor === "auto" || cursor === "default";
  };

  const { width, height } = size;
  const candidates: { x: number; y: number }[] = [];
  const bar = document.querySelector('[data-testid="status-bar"]');
  if (bar !== null) {
    const box = bar.getBoundingClientRect();
    const y = Math.round(box.top + box.height / 2);
    const mid = Math.round(box.left + box.width / 2);
    // The middle of the bar first, then outward in both directions.
    for (let d = 0; d < box.width / 2; d += 8) {
      candidates.push({ x: mid + d, y }, { x: mid - d, y });
    }
  }
  for (let y = height - 2; y > 0; y -= 16) {
    for (let x = width - 2; x > 0; x -= 16) candidates.push({ x, y });
  }

  return (
    candidates.find(({ x, y }) => x >= 0 && x < width && y >= 0 && y < height && free(x, y)) ?? null
  );
}
