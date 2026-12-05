/**
 * An opened History entry scrolls into view (B-034): its name on top, also when
 * the entry is taller than the list (#6448): the title row then stays pinned.
 */
import { describe, it, expect, afterEach } from "vitest";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useRevealWhenOpened } from "./useRevealWhenOpened";

/** A list of 200px, scrolled to 0, with one entry that opens. */
function Entry({ open }: { open: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useRevealWhenOpened(ref, open);
  return (
    <div className="automation-history__list" data-testid="list">
      <div ref={ref} data-testid="entry" />
    </div>
  );
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function rect(top: number, height: number): DOMRect {
  return { top, bottom: top + height, height, left: 0, right: 100, width: 100 } as DOMRect;
}

/**
 * Open an entry at `top` (in the page) of `height`; the list's view is 100..300,
 * with a bottom fade of `fade` (its scroll padding).
 */
function openAt(top: number, height: number, fade = ""): number {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<Entry open={false} />));
  const list = container.querySelector<HTMLElement>("[data-testid=list]")!;
  const entry = container.querySelector<HTMLElement>("[data-testid=entry]")!;
  list.getBoundingClientRect = () => rect(100, 200);
  list.style.scrollPaddingBottom = fade;
  entry.getBoundingClientRect = () => rect(top, height);
  act(() => root!.render(<Entry open={true} />));
  return list.scrollTop;
}

describe("useRevealWhenOpened", () => {
  it("puts an entry that fits with its name on top of the list", () => {
    expect(openAt(250, 120)).toBe(150);
  });

  it("puts an entry taller than the list with its name on top too (#6448)", () => {
    // Its end used to come into view instead, which scrolled the name away.
    expect(openAt(250, 260)).toBe(150);
  });

  it("does not trade the name for the list's bottom fade", () => {
    expect(openAt(250, 260, "16px")).toBe(150);
  });
});
