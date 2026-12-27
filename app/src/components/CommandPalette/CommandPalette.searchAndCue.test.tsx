/**
 * The palette's list cue and search field (#9474): the shared "12 more below"
 * while rows end below the list's edge, the shared search field with its clear
 * button (combobox ARIA kept), and "Clear search" on no match.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { act } from "react";
import {
  activeLabel,
  getInput,
  keydown,
  setupCommandPalette,
  typeInto,
} from "@/test/commandPaletteHarness";

vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: vi.fn(() => Promise.resolve()) }),
}));

setupCommandPalette();

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const listbox = () => document.querySelector<HTMLElement>('[role="listbox"]');
const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];

/**
 * Lay the list out: the listbox shows `visible` px from y=0, each option is
 * 30px tall, stacked in list order. jsdom has no layout of its own.
 */
function layOut(visible: number) {
  return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.getAttribute("role") === "listbox") {
      return { top: 0, height: visible, bottom: visible } as DOMRect;
    }
    const index = options().indexOf(this);
    if (index < 0) return { top: 0, height: 0, bottom: 0 } as DOMRect;
    return { top: index * 30, height: 30, bottom: index * 30 + 30 } as DOMRect;
  });
}

/** Re-measure, as a scroll of the list does. */
function scrollList() {
  act(() => {
    listbox()!.dispatchEvent(new Event("scroll"));
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CommandPalette list cue (#9474)", () => {
  it("says how many rows end below the list's edge", () => {
    layOut(60);
    scrollList();
    const total = options().length;
    expect(total).toBeGreaterThan(2);
    // Two 30px rows fit in 60px; the rest are below.
    expect(q("command-palette-more-below")?.textContent).toBe(`${total - 2} more below`);
    // Visual only: the count region tells a screen reader.
    expect(q("command-palette-more-below")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("is gone when every row is in view", () => {
    layOut(60);
    scrollList();
    expect(q("command-palette-more-below")).not.toBeNull();
    // A search that leaves rows that all fit.
    typeInto("production");
    layOut(10_000);
    scrollList();
    expect(q("command-palette-more-below")).toBeNull();
  });

  it("lets the list grow with the window, not a fixed 360px", async () => {
    const { readFileSync } = await import("fs");
    const { join, dirname } = await import("path");
    const { fileURLToPath } = await import("url");
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "CommandPalette.css"),
      "utf8"
    );
    const rule = /\.command-palette__list \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/max-height:\s*clamp\(360px,[^;]*--ui-modal-vh[^;]*\)/);
  });
});

describe("CommandPalette search field (#9474)", () => {
  it("is the shared search field, keeping the combobox ARIA", () => {
    const input = getInput();
    expect(input.closest(".ui-search-input")).not.toBeNull();
    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(input.getAttribute("aria-controls")).toBe(listbox()?.id);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(
      document.querySelector('[role="option"][aria-selected="true"]')?.id
    );
  });

  it("its clear button empties the query, keeps focus and resets the highlight", () => {
    typeInto("production");
    expect(activeLabel()).toBe("Production Server");
    const clear = q("command-palette-clear");
    expect(clear?.getAttribute("aria-label")).toBe("Clear search");
    act(() => {
      clear!.focus();
      clear!.click();
    });
    expect(getInput().value).toBe("");
    expect(document.activeElement).toBe(getInput());
    expect(q("command-palette-clear")).toBeNull();
    // The highlight is back on the empty list's first row that can run.
    const first = options().find((o) => o.getAttribute("aria-disabled") === null);
    expect(first?.getAttribute("aria-selected")).toBe("true");
  });

  it("still goes back from a sub-picker on Backspace in an empty field", () => {
    typeInto("toggle favorite");
    keydown("Enter");
    expect(q("command-palette-picker")).not.toBeNull();
    keydown("Backspace");
    expect(q("command-palette-picker")).toBeNull();
  });
});

describe("CommandPalette no match (#9474)", () => {
  it("ends with Clear search, which empties the query and keeps focus", () => {
    typeInto("zzqqxx-nothing");
    const clear = q("command-palette-clear-search");
    expect(clear?.textContent).toBe("Clear search");
    // The last, quiet action.
    const actions = [...q("command-palette-empty")!.querySelectorAll("button")];
    expect(actions[actions.length - 1]).toBe(clear);
    act(() => {
      clear!.focus();
      clear!.click();
    });
    expect(getInput().value).toBe("");
    expect(document.activeElement).toBe(getInput());
    expect(q("command-palette-empty")).toBeNull();
  });

  it("offers Clear search in a sub-picker's no match too", () => {
    typeInto("toggle favorite");
    keydown("Enter");
    expect(q("command-palette-picker")).not.toBeNull();
    typeInto("zzqqxx-nothing");
    expect(q("command-palette-clear-search")).not.toBeNull();
    act(() => q("command-palette-clear-search")!.click());
    expect(getInput().value).toBe("");
    // Still in the picker.
    expect(q("command-palette-picker")).not.toBeNull();
  });
});
