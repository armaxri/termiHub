/**
 * An editor's footer status line on its own full-width row above the actions
 * (#9665, #9713): the shared `ModalFootStatus` row. Beside three buttons the
 * line was squeezed into a narrow column and wrapped to ragged lines.
 */

import { expect, type Page } from "@playwright/test";

/**
 * Checks that the line `status` takes the full width of the footer `foot`, sits
 * above its buttons, and that the buttons stay on one row.
 */
export async function expectStatusRow(page: Page, foot: string, status: string): Promise<void> {
  const footer = page.locator(foot);
  // The footer's item that holds the line: its row, whatever wraps the text.
  const line = await page.locator(status).evaluate((el, footSelector) => {
    const root = document.querySelector(footSelector);
    let item: Element = el;
    while (item.parentElement && item.parentElement !== root) item = item.parentElement;
    const { y, width, height } = item.getBoundingClientRect();
    return { y, width, height };
  }, foot);
  const room = await footer.evaluate((el) => {
    const style = getComputedStyle(el);
    return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  });
  const buttons = await footer.locator(":scope > button, :scope > * > button").all();
  expect(buttons.length, `${foot} has its actions`).toBeGreaterThan(0);
  const tops = await Promise.all(buttons.map(async (b) => (await b.boundingBox())!.y));
  expect(line.width, `${status} takes the footer's full width`).toBeGreaterThanOrEqual(room * 0.95);
  expect(line.y + line.height, `${status} sits above the actions`).toBeLessThanOrEqual(
    Math.min(...tops)
  );
  expect(Math.max(...tops) - Math.min(...tops), `${foot}: the actions stay one row`).toBeLessThan(
    2
  );
}
