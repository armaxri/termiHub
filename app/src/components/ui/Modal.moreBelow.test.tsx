/**
 * A dialog that lists rows says how many are out of view (#8420): the shared
 * "3 more below" leads its footer while rows end below the body's edge.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Modal } from "./Modal";
import { Button } from "./Button";

let container: HTMLDivElement;
let root: Root;

/** Give `el` a box from `top`, `height` tall. */
function place(el: Element, top: number, height: number) {
  el.getBoundingClientRect = () => ({ top, height, bottom: top + height }) as DOMRect;
}

function renderList(moreBelowRows?: string) {
  act(() => {
    root.render(
      <Modal
        data-testid="list"
        open
        onOpenChange={() => {}}
        title="Quit termiHub?"
        moreBelowRows={moreBelowRows}
        footer={<Button>Cancel</Button>}
      >
        {["a", "b", "c", "d"].map((id) => (
          <div key={id} className="row" data-testid={`row-${id}`}>
            {id}
          </div>
        ))}
      </Modal>
    );
  });
}

/** A 100px body from y=0 holding four 40px rows: c and d end below it. */
function layOut() {
  const body = document.querySelector(".ui-modal__body") as HTMLElement;
  place(body, 0, 100);
  ["a", "b", "c", "d"].forEach((id, i) =>
    place(document.querySelector(`[data-testid="row-${id}"]`)!, i * 40, 40)
  );
  act(() => {
    body.dispatchEvent(new Event("scroll"));
  });
}

const cue = () => document.querySelector('[data-testid="list-more-below"]');

describe("Modal moreBelowRows (#8420)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("leads the footer with how many rows end below the body", () => {
    renderList(".row");
    layOut();
    expect(cue()?.textContent).toBe("2 more below");
    expect(cue()?.className).toBe("ui-more-below");
    expect(cue()?.getAttribute("aria-hidden")).toBe("true");
    const foot = document.querySelector(".ui-modal__foot")!;
    expect(foot.firstElementChild).toBe(cue());
  });

  it("goes away once the last row is in view", () => {
    renderList(".row");
    layOut();
    const body = document.querySelector(".ui-modal__body") as HTMLElement;
    place(body, 0, 200);
    act(() => {
      body.dispatchEvent(new Event("scroll"));
    });
    expect(cue()).toBeNull();
  });

  it("says nothing for a dialog that lists no rows", () => {
    renderList();
    layOut();
    expect(cue()).toBeNull();
  });
});
