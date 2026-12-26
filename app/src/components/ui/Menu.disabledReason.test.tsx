/**
 * #9023: one "off with a reason" contract for menu rows. A row given a
 * `disabledReason` is aria-disabled rather than Radix `disabled`, so the
 * arrows still reach it; selecting it does nothing; and the reason is its
 * description, shown under the label on keyboard focus.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { offReasonOf } from "@/test/offReason";
import { flushAsync } from "@/test/flushAsync";
import {
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuCheckboxItem,
  MenuItem,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "./Menu";

const UI_CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "ui.css"), "utf8");

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function OpenDropdown({ children }: { children: React.ReactNode }) {
  return (
    <DropdownMenuRoot open modal={false}>
      <DropdownMenuTrigger aria-label="Actions">⋯</DropdownMenuTrigger>
      <DropdownMenuContent data-testid="menu">{children}</DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

function render(ui: React.ReactElement): void {
  act(() => root.render(<OpenDropdown>{ui}</OpenDropdown>));
}

/** Press ArrowDown on the focused row; Radix moves focus on a timer. */
async function arrowDown(): Promise<void> {
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
  });
  await flushAsync();
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("menu rows off with a reason (#9023)", () => {
  it("stays reachable by the arrows, unlike a plainly disabled row", async () => {
    render(
      <>
        <MenuItem data-testid="first">First</MenuItem>
        <MenuItem data-testid="plain" disabled>
          Plain
        </MenuItem>
        <MenuItem data-testid="off" disabledReason="Turn it on in Settings first">
          Run
        </MenuItem>
      </>
    );
    act(() => q("first")!.focus());
    await arrowDown();
    expect(document.activeElement).toBe(q("off"));
    expect(offReasonOf(q("off"))).toBe("Turn it on in Settings first");
    // The plain one keeps Radix's own disabled row, with nothing to say.
    expect(q("plain")!.getAttribute("aria-describedby")).toBeNull();
  });

  it("ignores select and keeps the menu open", () => {
    const onSelect = vi.fn();
    render(
      <MenuItem data-testid="off" disabledReason="Nothing to reset" onSelect={onSelect}>
        Reset
      </MenuItem>
    );
    const row = q("off")!;
    act(() => row.click());
    act(() => {
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onSelect).not.toHaveBeenCalled();
    expect(q("menu")).not.toBeNull();
  });

  it("keeps the reason out of the row's name, and borrows the disabled look", () => {
    render(
      <MenuItem data-testid="off" disabledReason="Nothing to reset">
        Reset
      </MenuItem>
    );
    const row = q("off")!;
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.hasAttribute("data-disabled")).toBe(true);
    expect(row.querySelector(".ui-menu__off-reason")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("wins over a bare disabled, so the row stays reachable", () => {
    render(
      <MenuItem data-testid="off" disabled disabledReason="The agent is reconnecting">
        Paste
      </MenuItem>
    );
    act(() => q("off")!.focus());
    expect(document.activeElement).toBe(q("off"));
    expect(offReasonOf(q("off"))).toBe("The agent is reconnecting");
  });

  it("speaks a hint that already says the reason only once", () => {
    render(
      <MenuItem
        data-testid="off"
        disabledReason="Can't start: no hotkeys"
        hint="Can't start: no hotkeys"
      >
        Hotkey
      </MenuItem>
    );
    const row = q("off")!;
    expect(row.querySelector(".ui-menu__hint")!.getAttribute("aria-hidden")).toBe("true");
    expect(offReasonOf(row)).toBe("Can't start: no hotkeys");
  });

  it("speaks a description that already says the reason only once (#9283)", () => {
    render(
      <MenuItem data-testid="off" disabledReason="Input is paused" description="Input is paused">
        Paste
      </MenuItem>
    );
    const row = q("off")!;
    expect(row.querySelector(".ui-menu__description")!.getAttribute("aria-hidden")).toBe("true");
    expect(row.querySelector(".ui-menu__off-reason")!.parentElement!.hidden).toBe(true);
    expect(offReasonOf(row)).toBe("Input is paused");
  });

  it("works on an on/off row too", () => {
    const onSelect = vi.fn();
    render(
      <MenuCheckboxItem
        data-testid="rts"
        checked={false}
        disabledReason="Flow control drives RTS"
        onSelect={onSelect}
      >
        RTS
      </MenuCheckboxItem>
    );
    act(() => q("rts")!.click());
    expect(onSelect).not.toHaveBeenCalled();
    expect(offReasonOf(q("rts"))).toBe("Flow control drives RTS");
  });

  it("an off submenu row opens nothing", () => {
    render(
      <MenuSub>
        <MenuSubTrigger data-testid="size" disabledReason="Nothing to change here">
          Text size
        </MenuSubTrigger>
        <MenuSubContent>
          <MenuItem data-testid="inner">Bigger</MenuItem>
        </MenuSubContent>
      </MenuSub>
    );
    const row = q("size")!;
    expect(row.getAttribute("aria-haspopup")).toBe("menu");
    act(() => row.click());
    act(() => {
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(q("inner")).toBeNull();
    expect(offReasonOf(row)).toBe("Nothing to change here");
  });

  it("shows the reason line only while the row has keyboard focus", () => {
    expect(UI_CSS).toMatch(/\.ui-menu__off-reason\s*\{[^}]*display: none/);
    expect(UI_CSS).toMatch(
      /\.ui-menu__item\[data-off-reason\]:focus-visible \.ui-menu__off-reason\s*\{[^}]*display: block/
    );
  });
});
