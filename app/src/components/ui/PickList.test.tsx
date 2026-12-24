import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { PickList, PickRow, pickActionLabel } from "./PickList";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => root.render(ui));
}

const q = (sel: string) => container.querySelector(sel) as HTMLElement | null;

describe("PickRow (#8439)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("draws check box, name, badges and kind on one line, details and status below", () => {
    render(
      <PickList data-testid="list">
        <PickRow
          id="r1"
          checked={false}
          onCheckedChange={vi.fn()}
          name="Build box"
          kind="SSH"
          badges={<span data-testid="pill">Keeps in background</span>}
          details={<span data-testid="detail">When termiHub starts</span>}
          status={{ kind: "warning", message: "device offline", testId: "warn" }}
          checkboxTestId="check"
          data-testid="row"
        >
          <span data-testid="extra">more</span>
        </PickRow>
      </PickList>
    );
    expect(q('[data-testid="list"]')!.classList.contains("ui-pick-list")).toBe(true);
    const row = q('[data-testid="row"]')!;
    expect(row.tagName).toBe("LI");
    expect(row.classList.contains("ui-pick-row")).toBe(true);
    const head = row.querySelector(".ui-pick-row__head")!;
    const order = Array.from(head.children).map(
      (el) => el.className || el.getAttribute("data-testid")
    );
    expect(order).toEqual(["ui-pick-row__name", "pill", "ui-pick-row__kind"]);
    expect(head.querySelector('[data-testid="pill"]')).not.toBeNull();
    expect(row.querySelector(".ui-pick-row__details")!.textContent).toBe("When termiHub starts");
    expect(row.querySelector('[data-testid="extra"]')).not.toBeNull();
    const status = q('[data-testid="warn"]')!;
    expect(status.closest(".ui-pick-row__status")).not.toBeNull();
    expect(status.getAttribute("data-kind")).toBe("warning");
    expect(status.querySelector("svg.ui-inline-status__icon")).not.toBeNull();
  });

  it("labels the check box with the name and reports a toggle", () => {
    const onChange = vi.fn();
    render(
      <PickList>
        <PickRow
          id="r1"
          checked={false}
          onCheckedChange={onChange}
          name="Build box"
          checkboxTestId="check"
        />
      </PickList>
    );
    const label = q(".ui-pick-row__name") as HTMLLabelElement;
    expect(label.htmlFor).toBe("r1");
    act(() => label.click());
    expect(onChange).toHaveBeenCalledWith(true);
    expect(q(".ui-pick-row__kind")).toBeNull();
    expect(q(".ui-pick-row__status")).toBeNull();
  });

  it("forwards an explicit accessible name to the check box", () => {
    render(
      <PickList>
        <PickRow
          id="r1"
          checked
          onCheckedChange={vi.fn()}
          name="Build box"
          checkboxLabel="Reopen Build box"
          checkboxTestId="check"
        />
      </PickList>
    );
    expect(q('[data-testid="check"]')!.getAttribute("aria-label")).toBe("Reopen Build box");
  });
});

describe("pickActionLabel (#8439)", () => {
  it("counts what is ticked and drops the count at zero", () => {
    expect(pickActionLabel("Turn on", 0)).toBe("Turn on selected");
    expect(pickActionLabel("Turn on", 2)).toBe("Turn on 2 selected");
  });
});
