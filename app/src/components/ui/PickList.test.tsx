import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  PickAllHeader,
  PickFolder,
  PickList,
  PickOption,
  PickOptionFolder,
  PickRow,
  pickActionLabel,
  pickCountLabel,
} from "./PickList";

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

  it("says in words why a row cannot be picked (#9950)", () => {
    const onChange = vi.fn();
    render(
      <PickList>
        <PickRow
          id="r1"
          checked={false}
          onCheckedChange={onChange}
          name="Build box"
          kind="SSH"
          disabledReason="Not connected"
          checkboxTestId="check"
        />
      </PickList>
    );
    const box = q('[data-testid="check"]') as HTMLButtonElement;
    expect(box.disabled).toBe(true);
    // The name dims with the box, as every disabled choice's label does.
    expect(q("label")!.hasAttribute("data-disabled")).toBe(true);
    // The reason is visible text after the name, and the box's description.
    const reason = q('[data-testid="check-reason"]')!;
    expect(reason.textContent).toBe("Not connected");
    expect(reason.classList.contains("ui-pick-row__reason")).toBe(true);
    expect(reason.closest("label")).toBeNull();
    expect(box.getAttribute("aria-describedby")).toBe(reason.id);
    const head = Array.from(q(".ui-pick-row__head")!.children).map((el) => el.className);
    expect(head).toEqual(["ui-pick-row__name", "ui-pick-row__reason", "ui-pick-row__kind"]);
    act(() => box.click());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("an enabled row has no reason and no description", () => {
    render(
      <PickList>
        <PickRow
          id="r1"
          checked
          onCheckedChange={vi.fn()}
          name="Build box"
          checkboxTestId="check"
        />
      </PickList>
    );
    const box = q('[data-testid="check"]') as HTMLButtonElement;
    expect(box.disabled).toBe(false);
    expect(box.hasAttribute("aria-describedby")).toBe(false);
    expect(q(".ui-pick-row__reason")).toBeNull();
    expect(q("label")!.hasAttribute("data-disabled")).toBe(false);
  });
});

describe("pickActionLabel (#8439)", () => {
  it("counts what is ticked and drops the count at zero", () => {
    expect(pickActionLabel("Turn on", 0)).toBe("Turn on selected");
    expect(pickActionLabel("Turn on", 2)).toBe("Turn on 2 selected");
  });
});

describe("PickAllHeader (#8547)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const noun = { one: "tab", many: "tabs" };
  const header = (ticked: number, total: number, onCheckedChange = vi.fn()) =>
    render(
      <PickAllHeader
        total={total}
        ticked={ticked}
        onCheckedChange={onCheckedChange}
        noun={noun}
        testIdPrefix="p"
      />
    );
  const box = () => q('[data-testid="p-select-all"]')!;

  it("counts the ticked rows, singular and plural", () => {
    header(2, 7);
    expect(q('[data-testid="p-count"]')!.textContent).toBe("2 of 7 tabs selected");
    header(1, 1);
    expect(q('[data-testid="p-count"]')!.textContent).toBe("1 of 1 tab selected");
  });

  it("is mixed for a partial pick and ticks everything from there", () => {
    const onChange = vi.fn();
    header(2, 7, onChange);
    expect(box().getAttribute("aria-checked")).toBe("mixed");
    expect(box().getAttribute("aria-label")).toBe("Select all tabs");
    act(() => box().click());
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("clears everything when every row is ticked", () => {
    const onChange = vi.fn();
    header(3, 3, onChange);
    expect(box().getAttribute("aria-checked")).toBe("true");
    act(() => box().click());
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("takes a count line, an accessible name and a description from the list (#8564)", () => {
    render(
      <PickAllHeader
        total={2}
        ticked={2}
        onCheckedChange={vi.fn()}
        noun={noun}
        label={pickCountLabel(3, 4, noun)}
        aria-label="Select all tabs without a proxy"
        aria-describedby="why"
        testIdPrefix="p"
      />
    );
    expect(q('[data-testid="p-count"]')!.textContent).toBe("3 of 4 tabs selected");
    // The box follows `ticked`/`total`, not the count line.
    expect(box().getAttribute("aria-checked")).toBe("true");
    expect(box().getAttribute("aria-label")).toBe("Select all tabs without a proxy");
    expect(box().getAttribute("aria-describedby")).toBe("why");
  });

  it("the count is the box's label, and an empty list disables it", () => {
    const onChange = vi.fn();
    header(0, 4, onChange);
    act(() => q('[data-testid="p-count"]')!.click());
    expect(onChange).toHaveBeenCalledWith(true);
    header(0, 0);
    expect((box() as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("PickFolder (#9664)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const folder = (ticked: number, onCheckedChange = vi.fn()) => (
    <PickList>
      <PickFolder
        name="Work"
        total={2}
        ticked={ticked}
        onCheckedChange={onCheckedChange}
        checkboxLabel="All in Work"
        testIdPrefix="f"
      >
        <PickRow id="a" checked={false} onCheckedChange={vi.fn()} name="a" data-testid="row" />
      </PickFolder>
    </PickList>
  );

  it("draws a folder icon, a box and the name, with its rows indented under it", () => {
    render(folder(0));
    const li = q('[data-testid="f"]')!;
    expect(li.tagName).toBe("LI");
    const head = li.querySelector(".ui-pick-folder__head")!;
    expect(head.querySelector("svg.ui-pick-folder__icon")).not.toBeNull();
    expect(q('[data-testid="f-label"]')!.textContent).toBe("Work");
    expect(q('[data-testid="f-check"]')!.getAttribute("aria-label")).toBe("All in Work");
    // The rows sit in the indented child list, not beside the head.
    const children = q('[data-testid="f-children"]')!;
    expect(children.classList.contains("ui-pick-folder__children")).toBe(true);
    expect(children.contains(q('[data-testid="row"]'))).toBe(true);
  });

  it("is tri-state and ticks or clears everything in it", () => {
    const onChange = vi.fn();
    render(folder(0, onChange));
    expect(q('[data-testid="f-check"]')!.getAttribute("aria-checked")).toBe("false");
    act(() => q('[data-testid="f-check"]')!.click());
    expect(onChange).toHaveBeenLastCalledWith(true);
    render(folder(1, onChange));
    expect(q('[data-testid="f-check"]')!.getAttribute("aria-checked")).toBe("mixed");
    render(folder(2, onChange));
    expect(q('[data-testid="f-check"]')!.getAttribute("aria-checked")).toBe("true");
    act(() => q('[data-testid="f-check"]')!.click());
    expect(onChange).toHaveBeenLastCalledWith(false);
  });
});

describe("PickOption / PickOptionFolder (#9946)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const optionProps = (selected: boolean, onClick = vi.fn()) => ({
    id: "opt-1",
    role: "option" as const,
    "aria-selected": selected,
    onMouseMove: vi.fn(),
    onClick,
  });

  it("draws a single-select option in the pick row look: glyph, name, kind, details", () => {
    const onClick = vi.fn();
    render(
      <PickList id="lb" role="listbox" aria-label="Things" data-testid="list">
        <PickOption
          option={optionProps(true, onClick)}
          icon={<svg data-testid="glyph" />}
          name="Build box"
          kind="SSH"
          details="build.example.com"
          data-testid="row"
        />
      </PickList>
    );
    const list = q('[data-testid="list"]')!;
    expect(list.getAttribute("role")).toBe("listbox");
    expect(list.id).toBe("lb");
    expect(list.getAttribute("aria-label")).toBe("Things");
    const row = q('[data-testid="row"]')!;
    expect(row.tagName).toBe("LI");
    expect(row.getAttribute("role")).toBe("option");
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(row.classList.contains("ui-pick-row")).toBe(true);
    expect(row.classList.contains("ui-pick-option")).toBe(true);
    // No check box: one click picks it.
    expect(row.querySelector('[role="checkbox"]')).toBeNull();
    expect(row.querySelector(".ui-pick-row__icon [data-testid='glyph']")).not.toBeNull();
    expect(row.querySelector(".ui-pick-row__name")!.textContent).toBe("Build box");
    expect(row.querySelector(".ui-pick-row__kind")!.textContent).toBe("SSH");
    expect(row.querySelector(".ui-pick-row__details")!.textContent).toBe("build.example.com");
    act(() => row.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("is a disabled option without combobox props, with its note under the name", () => {
    render(
      <PickList>
        <PickOption
          name="No connections"
          status={{ kind: "info", message: "Nothing saved here" }}
          data-testid="row"
        />
      </PickList>
    );
    const row = q('[data-testid="row"]')!;
    expect(row.getAttribute("role")).toBe("option");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.getAttribute("aria-selected")).toBe("false");
    const status = row.querySelector(".ui-pick-row__status")!;
    expect(status.textContent).toContain("Nothing saved here");
    expect(status.querySelector("svg")).not.toBeNull();
    // A note on a row, not a live region inside an option.
    expect(row.querySelector('[role="status"]')).toBeNull();
  });

  it("draws a folder as a group: folder icon and name, its options indented", () => {
    render(
      <PickList role="listbox">
        <PickOptionFolder name="Work / Dev" data-testid="f">
          <PickOption option={optionProps(false)} name="a" data-testid="row" />
        </PickOptionFolder>
      </PickList>
    );
    const li = q('[data-testid="f"]')!;
    expect(li.tagName).toBe("LI");
    expect(li.getAttribute("role")).toBe("group");
    expect(li.classList.contains("ui-pick-folder")).toBe(true);
    const label = document.getElementById(li.getAttribute("aria-labelledby")!)!;
    expect(label.textContent).toBe("Work / Dev");
    expect(li.querySelector(".ui-pick-folder__head .ui-pick-folder__icon svg")).not.toBeNull();
    // No box: a single-select folder only groups.
    expect(li.querySelector('[role="checkbox"]')).toBeNull();
    const children = li.querySelector(".ui-pick-folder__children")!;
    expect(children.getAttribute("role")).toBe("none");
    expect(children.contains(q('[data-testid="row"]'))).toBe(true);
  });

  it("takes its own head icon and a mark after the name", () => {
    render(
      <PickList role="listbox">
        <PickOptionFolder
          name="Edge"
          icon={<svg data-testid="agent-glyph" />}
          mark={<span data-testid="mark">Offline</span>}
          data-testid="f"
        >
          <PickOption name="x" />
        </PickOptionFolder>
      </PickList>
    );
    const head = q('[data-testid="f"]')!.querySelector(".ui-pick-folder__head")!;
    expect(head.querySelector("[data-testid='agent-glyph']")).not.toBeNull();
    expect(head.querySelector("[data-testid='mark']")!.textContent).toBe("Offline");
  });
});
