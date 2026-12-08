/**
 * #6847: a filter match the middle cut would hide moves the cut, so the row
 * shows why it matched: `Production…Frankfurt datacenter`. jsdom has no
 * layout, so whether the head hides the match is stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TruncatedText } from "./TruncatedText";
import type { MatchRange } from "@/utils/textHighlight";

const hidden = vi.hoisted(() => ({ value: false }));

vi.mock("@/utils/textHighlight", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/textHighlight")>();
  return { ...actual, matchHiddenInHead: () => hidden.value };
});

const NAME = "Production database replica in the Frankfurt datacenter";
const FRANKFURT: MatchRange = { start: 35, end: 44 };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  hidden.value = false;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(highlight: MatchRange | null): { head: string; tail: string } {
  act(() =>
    root.render(
      <TruncatedText data-testid="txt" keepEnd={8} highlight={highlight}>
        {NAME}
      </TruncatedText>
    )
  );
  return {
    head: container.querySelector(".ui-truncate__head")?.textContent ?? "",
    tail: container.querySelector(".ui-truncate__tail")?.textContent ?? "",
  };
}

describe("TruncatedText: a match in the hidden middle (#6847)", () => {
  it("keeps the usual cut when the match is visible", () => {
    expect(NAME.slice(FRANKFURT.start, FRANKFURT.end)).toBe("Frankfurt");
    expect(render(FRANKFURT).tail).toBe("datacenter");
  });

  it("starts the tail at the match's word when the head hides it", () => {
    hidden.value = true;
    const { head, tail } = render(FRANKFURT);
    expect(tail).toBe("Frankfurt datacenter");
    // The label's text is still the whole name.
    expect(head + tail).toBe(NAME);
  });

  it("starts the tail at the word a mid-word match begins in", () => {
    hidden.value = true;
    expect(render({ start: 40, end: 44 }).tail).toBe("Frankfurt datacenter");
  });

  it("cuts as usual again once the filter is cleared", () => {
    hidden.value = true;
    expect(render(FRANKFURT).tail).toBe("Frankfurt datacenter");
    expect(render(null).tail).toBe("datacenter");
  });

  it("never moves the cut for a match in the first word", () => {
    hidden.value = true;
    expect(render({ start: 0, end: 4 }).tail).toBe("datacenter");
  });
});
