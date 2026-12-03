import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Select, SelectGroup, SelectItem, SelectLabel, SelectSeparator } from "./Select";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

const OPTIONS = [
  { value: "ssh", label: "SSH" },
  { value: "serial", label: "Serial" },
  { value: "telnet", label: "Telnet" },
];

describe("Select", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders a trigger with the base class and the selected label", () => {
    render(<Select data-testid="sel" value="serial" onChange={() => {}} options={OPTIONS} />);
    const trigger = document.querySelector('[data-testid="sel"]') as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    expect(trigger.classList.contains("ui-select__trigger")).toBe(true);
    // Radix renders the selected option's label into the trigger value slot.
    expect(trigger.textContent).toContain("Serial");
  });

  it("shows the placeholder when no value is selected", () => {
    render(
      <Select
        data-testid="sel"
        value={undefined}
        onChange={() => {}}
        options={OPTIONS}
        placeholder="Pick one"
      />
    );
    const trigger = document.querySelector('[data-testid="sel"]') as HTMLButtonElement;
    expect(trigger.textContent).toContain("Pick one");
  });

  it("reflects the disabled state on the trigger", () => {
    render(<Select data-testid="sel" value="ssh" onChange={() => {}} options={OPTIONS} disabled />);
    const trigger = document.querySelector('[data-testid="sel"]') as HTMLButtonElement;
    expect(trigger.hasAttribute("disabled")).toBe(true);
  });

  it("opens the listbox and lists all options when the trigger is activated", () => {
    render(<Select data-testid="sel" value="ssh" onChange={() => {}} options={OPTIONS} />);
    const trigger = document.querySelector('[data-testid="sel"]') as HTMLButtonElement;
    // Radix opens on keyboard activation; dispatch the pointer + keyboard path.
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const items = document.querySelectorAll('[role="option"]');
    expect(items.length).toBe(OPTIONS.length);
    const labels = Array.from(items).map((i) => i.textContent);
    expect(labels.join(" ")).toContain("Telnet");
  });

  it("tags the open listbox with <testid>-listbox (#6321)", () => {
    render(<Select data-testid="sel" value="ssh" onChange={() => {}} options={OPTIONS} />);
    expect(document.querySelector('[data-testid="sel-listbox"]')).toBeNull();
    const trigger = document.querySelector('[data-testid="sel"]') as HTMLButtonElement;
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const listbox = document.querySelector('[data-testid="sel-listbox"]');
    expect(listbox?.getAttribute("role")).toBe("listbox");
    expect(listbox?.querySelectorAll('[role="option"]').length).toBe(OPTIONS.length);
  });

  it.each([
    [false, false],
    [true, true],
  ])(
    "sizes the list to the trigger only when matchTriggerWidth=%s opts in (#6327)",
    (opt, widened) => {
      render(
        <Select
          data-testid="sel"
          value="ssh"
          onChange={() => {}}
          options={OPTIONS}
          matchTriggerWidth={opt}
        />
      );
      const trigger = document.querySelector('[data-testid="sel"]') as HTMLButtonElement;
      act(() => {
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      const listbox = document.querySelector('[data-testid="sel-listbox"]') as HTMLElement;
      expect(listbox.classList.contains("ui-select__content")).toBe(true);
      expect(listbox.classList.contains("ui-select__content--trigger-width")).toBe(widened);
    }
  );

  it("shows an option's description in the list but not in the trigger (#6327)", () => {
    render(
      <Select
        data-testid="sel"
        value="fish"
        onChange={() => {}}
        options={[{ value: "fish", label: "fish", description: "/opt/homebrew/bin/fish" }]}
      />
    );
    const trigger = document.querySelector('[data-testid="sel"]') as HTMLButtonElement;
    expect(trigger.textContent).not.toContain("/opt/homebrew/bin/fish");
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const desc = document.querySelector('[role="option"] .ui-select__item-desc');
    expect(desc?.textContent).toBe("/opt/homebrew/bin/fish");
  });

  it("renders group, separator and label skins in the children mode (UISF2-009)", () => {
    render(
      <Select data-testid="sel" value="ssh" onChange={() => {}}>
        <SelectItem value="ssh">SSH</SelectItem>
        <SelectGroup data-testid="grp">
          <SelectSeparator data-testid="sep" />
          <SelectLabel data-testid="lbl">Plugins</SelectLabel>
          <SelectItem value="mqtt">MQTT</SelectItem>
        </SelectGroup>
      </Select>
    );
    const trigger = document.querySelector('[data-testid="sel"]') as HTMLButtonElement;
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const group = document.querySelector('[data-testid="grp"]') as HTMLElement;
    expect(group.getAttribute("role")).toBe("group");
    expect(group.classList.contains("ui-select__group")).toBe(true);
    expect(
      document.querySelector('[data-testid="sep"]')!.classList.contains("ui-select__separator")
    ).toBe(true);
    const label = document.querySelector('[data-testid="lbl"]') as HTMLElement;
    expect(label.classList.contains("ui-select__group-label")).toBe(true);
    // Radix labels the group by its heading for assistive tech.
    expect(group.getAttribute("aria-labelledby")).toBe(label.id);
    expect(document.querySelectorAll('[role="option"]').length).toBe(2);
  });
});
