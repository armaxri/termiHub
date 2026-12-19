/**
 * #8135: at the minimum sidebar width a focused row's action took its slot
 * from the cut name's head alone, so a name with a long tail kept two
 * characters of its start (`SO… staging network`). The row sets the slot as
 * `--ui-truncate-hover-reserve` on the label, and the cut chooses its tail
 * for the label without it: the head keeps a readable start beside the action
 * (`SOCKS pro… network`).
 *
 * jsdom does not lay out, so widths are stubbed: every character 6px wide.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./textMeasure", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./textMeasure")>();
  return { ...actual, textMeasurer: () => (text: string) => Array.from(text).length * 6 };
});

import { hoverReserve, tailWithHeadRoom } from "./ellipsisGap";

const NAME_HEAD = "SOCKS proxy through the build box for the ";
const TAILS = ["staging network", "network"];

afterEach(() => {
  document.body.innerHTML = "";
});

/** A cut label `labelWidth` wide whose head (the name's start) is `headWidth` wide. */
function cutLabel(
  labelWidth: number,
  headWidth: number,
  reserve?: string,
  headScrollWidth = NAME_HEAD.length * 6
): HTMLElement {
  const label = document.createElement("span");
  if (reserve !== undefined) label.style.setProperty("--ui-truncate-hover-reserve", reserve);
  const head = document.createElement("span");
  head.className = "ui-truncate__head";
  head.textContent = NAME_HEAD;
  label.appendChild(head);
  document.body.appendChild(label);
  Object.defineProperty(label, "clientWidth", { value: labelWidth });
  Object.defineProperty(head, "clientWidth", { value: headWidth });
  Object.defineProperty(head, "scrollWidth", { value: headScrollWidth });
  return head;
}

describe("hoverReserve (#8135)", () => {
  it("reads the row's reserve from the label in px", () => {
    const head = cutLabel(150, 60, "28px");
    expect(hoverReserve(head.parentElement as HTMLElement)).toBe(28);
  });

  it("is 0 where no row sets one", () => {
    const head = cutLabel(150, 60);
    expect(hoverReserve(head.parentElement as HTMLElement)).toBe(0);
  });
});

describe("tailWithHeadRoom with a hover reserve (#8135)", () => {
  // "SOCK…" is 30px and "staging network" 90px: 120px of a 150px label.
  it("keeps the long tail when the label has room without a reserve", () => {
    expect(tailWithHeadRoom(cutLabel(150, 60), TAILS)).toBe(0);
  });

  it("gives the long tail up when the shown action would leave the head a stub", () => {
    expect(tailWithHeadRoom(cutLabel(150, 60, "40px"), TAILS)).toBe(1);
  });

  it("a head that fits at rest but not beside the action is cut too", () => {
    expect(tailWithHeadRoom(cutLabel(150, 80, "40px", 80), TAILS)).toBe(1);
  });
});

describe("tailWithHeadRoom on a label with no room (#8135 follow-up)", () => {
  // A label that has no width (jsdom, a collapsed folder, a hidden view) has
  // no room for any tail, whatever its reserve: the cut answers without
  // computing the label's style. Reading it for every row of a 300-row tree
  // made each render of the tree ~2.5x slower in jsdom (run 50443824971).
  it("does not read the label's style", () => {
    const head = cutLabel(0, 0, "40px");
    const spy = vi.spyOn(window, "getComputedStyle");
    try {
      expect(tailWithHeadRoom(head, TAILS)).toBe(0);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("tailWithHeadRoom for a tail that keeps a sibling's parting word (#6461)", () => {
  // Names that share their start part at one word (`staging network` beside
  // `production network`): that word is what tells the rows apart, so the
  // reserve does not cost it while the head keeps its readable start at rest
  // and two characters and "…" beside the shown action ("SO…", 18px), as a
  // crowded strip's chip does (GIVE_WAY_HEAD_CHARS). Run 50455569215: on
  // Linux a production row kept only `cluster` at the default width.
  it("keeps the parting tail where the head keeps two characters beside the action", () => {
    expect(tailWithHeadRoom(cutLabel(150, 60, "40px"), TAILS, true)).toBe(0);
  });

  it("gives it up when the shown action would leave the head less than that", () => {
    expect(tailWithHeadRoom(cutLabel(150, 60, "50px"), TAILS, true)).toBe(1);
  });

  it("gives it up when the head has no readable start even at rest", () => {
    expect(tailWithHeadRoom(cutLabel(118, 60, "4px"), TAILS, true)).toBe(1);
  });
});
