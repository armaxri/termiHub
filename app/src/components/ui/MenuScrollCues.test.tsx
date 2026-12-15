/**
 * #6660: menus fit the window. The context menu opens up from the pointer when
 * that gives it more room, and a menu that scrolls shows a cue toward its
 * hidden rows. The rendered fit is checked in tests/visual/menuFit.spec.ts.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { checkA11y } from "@/test/axe";
import {
  contextMenuAlignOffset,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MENU_COLLISION_PADDING,
  MenuItem,
} from "./Menu";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("contextMenuAlignOffset", () => {
  const VIEW = 600;

  it("grows down from the pointer when the menu fits below", () => {
    expect(contextMenuAlignOffset(100, 300, VIEW)).toBe(0);
  });

  it("grows up from the pointer when it does not fit below and there is more room above", () => {
    expect(contextMenuAlignOffset(550, 380, VIEW)).toBe(-380);
  });

  it("stays down when there is no more room above than below", () => {
    expect(contextMenuAlignOffset(290, 500, VIEW)).toBe(0);
  });

  it("caps the upward offset to the window less the edge margins", () => {
    expect(contextMenuAlignOffset(560, 900, VIEW)).toBe(-(VIEW - 2 * MENU_COLLISION_PADDING));
  });

  it("grows down when no pointer position is known", () => {
    expect(contextMenuAlignOffset(null, 380, VIEW)).toBe(0);
  });
});

/** Makes `el` report a scroll geometry (jsdom has no layout). */
function fakeScroll(el: HTMLElement, scrollHeight: number, clientHeight: number) {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
}

function renderMenu() {
  act(() =>
    root.render(
      <DropdownMenuRoot open modal={false}>
        <DropdownMenuTrigger aria-label="Actions">⋯</DropdownMenuTrigger>
        <DropdownMenuContent data-testid="menu">
          <MenuItem>Copy</MenuItem>
          <MenuItem danger>Delete</MenuItem>
        </DropdownMenuContent>
      </DropdownMenuRoot>
    )
  );
  const menu = document.querySelector<HTMLElement>('[data-testid="menu"]')!;
  const cue = (dir: "up" | "down") =>
    menu.querySelector<HTMLElement>(`[data-scroll-cue="${dir}"]`)!;
  return { menu, cue };
}

describe("MenuScrollCues", () => {
  it("frames the rows with an up and a down cue, hidden while nothing scrolls", () => {
    const { menu, cue } = renderMenu();
    const children = Array.from(menu.children);
    expect(children[0]).toBe(cue("up"));
    expect(children[children.length - 1]).toBe(cue("down"));
    expect(cue("up").hidden).toBe(true);
    expect(cue("down").hidden).toBe(true);
    expect(cue("down").getAttribute("aria-hidden")).toBe("true");
  });

  it("shows the cue toward hidden rows and flips it as the menu scrolls", () => {
    const { menu, cue } = renderMenu();
    fakeScroll(menu, 500, 300);

    act(() => menu.dispatchEvent(new Event("scroll")));
    expect(cue("up").hidden).toBe(true);
    expect(cue("down").hidden).toBe(false);

    menu.scrollTop = 200;
    act(() => menu.dispatchEvent(new Event("scroll")));
    expect(cue("up").hidden).toBe(false);
    expect(cue("down").hidden).toBe(true);
  });

  it("scrolls the menu a page toward a pressed cue", () => {
    const { menu, cue } = renderMenu();
    fakeScroll(menu, 500, 300);
    act(() => menu.dispatchEvent(new Event("scroll")));
    let scrolled = 0;
    menu.scrollBy = ((opts: ScrollToOptions) => {
      scrolled += opts.top ?? 0;
    }) as typeof menu.scrollBy;

    act(() => {
      cue("down").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expect(scrolled).toBeGreaterThan(0);
  });

  it("has no a11y violations with a cue showing", async () => {
    const { menu } = renderMenu();
    fakeScroll(menu, 500, 300);
    act(() => menu.dispatchEvent(new Event("scroll")));
    expect(await checkA11y()).toHaveNoViolations();
  });
});
