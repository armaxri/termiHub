/**
 * Where a menu row's label starts (#8367): the left edge of the row's first
 * text, skipping its trailing key hint and hint text. Every row of a menu,
 * on/off or command, starts its label in one column.
 */

import type { Page } from "@playwright/test";

/** The left edge, in px, of the label of the menu row `testId`. */
export async function menuLabelLeft(page: Page, testId: string): Promise<number> {
  return page.locator(`[data-testid="${testId}"]`).evaluate((row) => {
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.textContent?.trim() &&
        !node.parentElement?.closest(".ui-menu__shortcut, .ui-menu__hint")
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_SKIP,
    });
    const text = walker.nextNode();
    if (!text) throw new Error("the row has no label");
    const range = document.createRange();
    range.selectNodeContents(text);
    // Leading whitespace (`<Icon /> {label}`) is not part of the label.
    const lead = (text.textContent ?? "").length - (text.textContent ?? "").trimStart().length;
    range.setStart(text, lead);
    return range.getBoundingClientRect().left;
  });
}
