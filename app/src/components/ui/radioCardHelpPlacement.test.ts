/**
 * #8878: in a narrow editor the choice cards stack (#8764), and a card's help
 * opened above it lay on the card above. Stacked, the help opens where no
 * other option is: beside the column, else above the first card or below the last.
 */
import { afterEach, describe, expect, it } from "vitest";

import { radioCardHelpPlacement } from "./radioCardHelpPlacement";
import { ROW_TOOLTIP_GAP } from "./rowTooltipPlacement";

/** Give `el` a fixed box, as a laid-out page would. */
function box(el: HTMLElement, left: number, top: number, width: number, height: number): void {
  el.getBoundingClientRect = () =>
    ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
}

function setWindowWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
}

/**
 * A card group with three cards, each followed by its hidden help span as
 * `RadioGroup` renders them. `stacked` puts them in one column at x `left`.
 */
function cards(stacked: boolean, left = 337, width = 439): HTMLElement[] {
  const group = document.createElement("div");
  group.className = "ui-radio-group ui-radio-group--cards";
  document.body.appendChild(group);
  return [0, 1, 2].map((i) => {
    const card = document.createElement("button");
    card.className = "ui-radio-card";
    group.appendChild(card);
    group.appendChild(document.createElement("span"));
    if (stacked) box(card, left, 155 + i * 62, width, 54);
    else box(card, 337 + i * 300, 155, 290, 80);
    return card;
  });
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("a stacked card's help never lies on another option (#8878)", () => {
  it("opens beside the column, on the side with room", () => {
    setWindowWidth(800);
    for (const card of cards(true)) {
      expect(radioCardHelpPlacement(card, "top")).toEqual({
        side: "left",
        sideOffset: ROW_TOOLTIP_GAP,
      });
    }
  });

  it("opens above the first card and below the last with no room beside", () => {
    setWindowWidth(500);
    const [first, middle, last] = cards(true, 100, 380);
    expect(radioCardHelpPlacement(first, "top")).toEqual({
      side: "top",
      sideOffset: ROW_TOOLTIP_GAP,
    });
    expect(radioCardHelpPlacement(last, "top")).toEqual({
      side: "bottom",
      sideOffset: ROW_TOOLTIP_GAP,
    });
    expect(radioCardHelpPlacement(middle, "top")).toBeNull();
  });

  it("keeps the group's side for cards side by side", () => {
    setWindowWidth(1280);
    for (const card of cards(false)) expect(radioCardHelpPlacement(card, "top")).toBeNull();
  });

  it("keeps a side the group already puts beside the cards", () => {
    setWindowWidth(800);
    for (const card of cards(true)) expect(radioCardHelpPlacement(card, "right")).toBeNull();
  });
});
