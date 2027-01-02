import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Combobox, type ComboboxOption } from "./Combobox";

let container: HTMLDivElement;
let root: Root;

const OPTIONS: ComboboxOption[] = [
  { value: "/dev/ttyACM0", label: "/dev/ttyACM0", description: "Arduino Uno" },
  { value: "/dev/ttyS0", label: "/dev/ttyS0" },
  { value: "/dev/ttyUSB0", label: "/dev/ttyUSB0", description: "FT232R USB UART" },
];

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

function input(): HTMLInputElement {
  return document.querySelector('[data-testid="cb"]') as HTMLInputElement;
}

function toggle(): HTMLButtonElement {
  return document.querySelector('[data-testid="cb-toggle"]') as HTMLButtonElement;
}

function listbox(): HTMLElement | null {
  return document.querySelector('[data-testid="cb-listbox"]');
}

function options(): HTMLElement[] {
  return Array.from(listbox()?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
}

function key(target: HTMLElement, k: string) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
}

function typeInto(el: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function Controlled({
  onChange,
  initial = "",
}: {
  onChange?: (v: string) => void;
  initial?: string;
}) {
  const [value, setValue] = React.useState(initial);
  return (
    <Combobox
      id="port"
      value={value}
      onChange={(v) => {
        setValue(v);
        onChange?.(v);
      }}
      options={OPTIONS}
      toggleLabel="Show detected ports"
      data-testid="cb"
    />
  );
}

describe("Combobox", () => {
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

  it("renders an editable combobox input with a visible, named open button", () => {
    render(<Controlled />);
    expect(input().tagName).toBe("INPUT");
    expect(input().getAttribute("role")).toBe("combobox");
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(toggle()).toBeTruthy();
    expect(toggle().getAttribute("aria-label")).toBe("Show detected ports");
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(listbox()).toBeNull();
  });

  it("opens the full list from the chevron, each option with its description", () => {
    render(<Controlled />);
    act(() => toggle().click());
    expect(listbox()).toBeTruthy();
    expect(listbox()!.getAttribute("role")).toBe("listbox");
    expect(input().getAttribute("aria-expanded")).toBe("true");
    expect(input().getAttribute("aria-controls")).toBe(listbox()!.id);
    expect(options().map((o) => o.getAttribute("data-value"))).toEqual([
      "/dev/ttyACM0",
      "/dev/ttyS0",
      "/dev/ttyUSB0",
    ]);
    expect(options()[2].textContent).toContain("/dev/ttyUSB0");
    expect(options()[2].textContent).toContain("FT232R USB UART");
  });

  it("closes again when the chevron is clicked a second time", () => {
    render(<Controlled />);
    act(() => toggle().click());
    act(() => toggle().click());
    expect(listbox()).toBeNull();
  });

  it("picks an option on click and closes", () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    act(() => toggle().click());
    act(() => options()[2].click());
    expect(onChange).toHaveBeenLastCalledWith("/dev/ttyUSB0");
    expect(input().value).toBe("/dev/ttyUSB0");
    expect(listbox()).toBeNull();
  });

  it("opens on ArrowDown, moves with the arrows, picks with Enter", () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    key(input(), "ArrowDown");
    expect(listbox()).toBeTruthy();
    expect(input().getAttribute("aria-activedescendant")).toBe(options()[0].id);
    key(input(), "ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe(options()[1].id);
    expect(options()[1].getAttribute("data-active")).toBe("true");
    key(input(), "ArrowUp");
    key(input(), "ArrowDown");
    key(input(), "Enter");
    expect(onChange).toHaveBeenLastCalledWith("/dev/ttyS0");
    expect(listbox()).toBeNull();
  });

  it("starts the keyboard on the current value", () => {
    render(<Controlled initial="/dev/ttyUSB0" />);
    key(input(), "ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe(options()[2].id);
    expect(options()[2].getAttribute("aria-selected")).toBe("true");
  });

  it("closes on Escape without changing the value", () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    key(input(), "ArrowDown");
    key(input(), "Escape");
    expect(listbox()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps free typing: a path that is not listed is accepted as typed", () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    typeInto(input(), "/tmp/termihub-serial-a");
    expect(onChange).toHaveBeenLastCalledWith("/tmp/termihub-serial-a");
    expect(input().value).toBe("/tmp/termihub-serial-a");
  });

  it("narrows the list to matches while typing", () => {
    render(<Controlled />);
    typeInto(input(), "usb");
    expect(options().map((o) => o.getAttribute("data-value"))).toEqual(["/dev/ttyUSB0"]);
    // A typed path nothing matches hides the list.
    typeInto(input(), "/tmp/x");
    expect(listbox()).toBeNull();
  });

  it("shows the whole list from the chevron even when the field has a value", () => {
    render(<Controlled initial="/dev/ttyUSB0" />);
    act(() => toggle().click());
    expect(options()).toHaveLength(3);
  });

  it("disables the chevron when there is nothing to list", () => {
    render(
      <Combobox
        value=""
        onChange={() => {}}
        options={[]}
        toggleLabel="Show detected ports"
        data-testid="cb"
      />
    );
    expect(toggle().disabled).toBe(true);
    key(input(), "ArrowDown");
    expect(listbox()).toBeNull();
  });

  it("shows a picked value by its name and stores the value for typed names (#9654)", () => {
    const names: Record<string, string> = { gitbash: "Git Bash" };
    const values: Record<string, string> = { "git bash": "gitbash" };
    const changes: string[] = [];
    function Named() {
      const [value, setValue] = React.useState("");
      return (
        <Combobox
          value={value}
          onChange={(v) => {
            setValue(v);
            changes.push(v);
          }}
          options={[{ value: "gitbash", label: "Git Bash" }]}
          toggleLabel="Show shells"
          format={(v) => names[v] ?? v}
          parse={(text) => values[text.toLowerCase()] ?? text}
          data-testid="cb"
        />
      );
    }
    render(<Named />);
    act(() => toggle().click());
    act(() => options()[0].click());
    expect(input().value).toBe("Git Bash");
    expect(changes).toEqual(["gitbash"]);
    act(() => toggle().click());
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
    act(() => toggle().click());

    typeInto(input(), "/bin/ksh");
    expect(input().value).toBe("/bin/ksh");
    typeInto(input(), "git bash");
    expect(input().value).toBe("Git Bash");
    expect(changes).toEqual(["gitbash", "/bin/ksh", "gitbash"]);
  });

  it("draws an option's icon before its label and names the field (#9744)", () => {
    render(
      <Combobox
        value=""
        onChange={() => {}}
        options={[
          {
            value: "a",
            label: "web-01",
            icon: <svg data-testid="cb-icon" aria-hidden="true" />,
          },
        ]}
        toggleLabel="Show connections"
        aria-label="Remote connection"
        data-testid="cb"
      />
    );
    expect(input().getAttribute("aria-label")).toBe("Remote connection");
    act(() => toggle().click());
    const label = options()[0].querySelector(".ui-combobox__option-label")!;
    expect(label.firstElementChild?.getAttribute("data-testid")).toBe("cb-icon");
    expect(label.textContent).toBe("web-01");
  });

  describe("keyboard on a long list (#10272)", () => {
    const LONG: ComboboxOption[] = Array.from({ length: 30 }, (_, i) => ({
      value: `/dev/ttyUSB${i}`,
      label: `/dev/ttyUSB${i}`,
    }));
    let scrolled: string[];

    beforeEach(() => {
      scrolled = [];
      Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
        scrolled.push(this.id);
      });
    });

    afterEach(() => {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    });

    function Long({ initial = "" }: { initial?: string }) {
      const [value, setValue] = React.useState(initial);
      return (
        <Combobox
          value={value}
          onChange={setValue}
          options={LONG}
          toggleLabel="Show detected ports"
          data-testid="cb"
        />
      );
    }

    function activeOption(): HTMLElement {
      const id = input().getAttribute("aria-activedescendant");
      expect(id).toBeTruthy();
      return document.getElementById(id!)!;
    }

    function selected(): HTMLElement[] {
      return options().filter((o) => o.getAttribute("aria-selected") === "true");
    }

    it("scrolls the active option into view and marks it aria-selected", () => {
      render(<Long />);
      for (let i = 0; i < 20; i++) key(input(), "ArrowDown");
      // The first ArrowDown opens on option 0; 19 more moves land on 19.
      expect(activeOption()).toBe(options()[19]);
      expect(selected()).toEqual([options()[19]]);
      expect(options()[19].getAttribute("data-active")).toBe("true");
      expect(scrolled[scrolled.length - 1]).toBe(options()[19].id);
    });

    it("keeps aria-selected off the saved value while another option is active", () => {
      render(<Long initial="/dev/ttyUSB3" />);
      key(input(), "ArrowDown");
      expect(activeOption()).toBe(options()[3]);
      key(input(), "ArrowDown");
      expect(selected()).toEqual([options()[4]]);
      expect(options()[3].getAttribute("aria-selected")).toBe("false");
      expect(options()[3].getAttribute("data-current")).toBe("true");
    });

    it("scrolls to the saved value when the list opens on it", () => {
      render(<Long initial="/dev/ttyUSB25" />);
      act(() => toggle().click());
      expect(activeOption()).toBe(options()[25]);
      expect(scrolled).toContain(options()[25].id);
    });

    it("moves with Home, End, Page Up and Page Down", () => {
      render(<Long />);
      key(input(), "ArrowDown");
      key(input(), "End");
      expect(activeOption()).toBe(options()[29]);
      expect(selected()).toEqual([options()[29]]);
      key(input(), "Home");
      expect(activeOption()).toBe(options()[0]);
      // jsdom has no layout, so a page is FALLBACK_PAGE_ROWS (10) rows.
      key(input(), "PageDown");
      expect(activeOption()).toBe(options()[10]);
      key(input(), "PageDown");
      key(input(), "PageDown");
      key(input(), "PageDown");
      expect(activeOption()).toBe(options()[29]);
      key(input(), "PageUp");
      expect(activeOption()).toBe(options()[19]);
      expect(scrolled[scrolled.length - 1]).toBe(options()[19].id);
    });

    it("leaves Home and End to the caret while the list is closed", () => {
      render(<Long />);
      key(input(), "End");
      expect(listbox()).toBeNull();
    });
  });
});
