/**
 * #9778: Settings ▸ Keyboard's "Find a shortcut" sits right on the rows it
 * filters. The page actions, Import / export and the legend come first; the
 * search row (field plus "Changed only") is the table's previous sibling and
 * stays pinned while the table scrolls; a search brings the first match into
 * view without moving the caret out of the field.
 *
 * jsdom computes no layout or cascade, so the stylesheet is read and the
 * scroll positions are stubbed.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { clearOverrides } from "@/services/keybindings";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { KeyboardSettings } from "./KeyboardSettings";
import { revealFirstShortcut } from "./revealFirstShortcut";

vi.mock("@/utils/cheatSheetPdf", () => ({ exportCheatSheet: vi.fn() }));
vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

async function renderPage() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <KeyboardSettings />
      </TooltipProvider>
    );
  });
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** Whether `a` comes before `b` in the document. */
function before(a: Element | null, b: Element | null): boolean {
  expect(a).not.toBeNull();
  expect(b).not.toBeNull();
  return Boolean(a!.compareDocumentPosition(b!) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/** A DOMRect with only the edges the helper reads. */
function rect(top: number, bottom: number): DOMRect {
  return { top, bottom, left: 0, right: 0, width: 0, height: bottom - top } as DOMRect;
}

describe("Settings ▸ Keyboard: the search sits on the table (#9778)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearOverrides();
    vi.restoreAllMocks();
  });

  it("puts the search row directly before the table", async () => {
    await renderPage();
    const bar = byTestId("keyboard-settings-search-bar");
    const groups = byTestId("keyboard-settings-groups");
    expect(bar?.contains(byTestId("keyboard-settings-search"))).toBe(true);
    expect(bar?.contains(byTestId("keyboard-settings-changed-only"))).toBe(true);
    expect(bar?.nextElementSibling).toBe(groups);
    expect(groups?.querySelector(".keyboard-settings__table")).not.toBeNull();
  });

  it("orders the page: page actions, Import / export, legend, search, table", async () => {
    await renderPage();
    const bar = byTestId("keyboard-settings-search-bar");
    expect(before(byTestId("keyboard-settings-export-pdf"), bar)).toBe(true);
    expect(before(byTestId("keyboard-settings-import-json"), bar)).toBe(true);
    expect(before(byTestId("keyboard-settings-legend"), bar)).toBe(true);
  });

  it("keeps the empty search result right under the field too", async () => {
    await renderPage();
    const input = byTestId("keyboard-settings-search") as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "zzzz-no-such-shortcut");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(
      byTestId("keyboard-settings-groups")?.contains(byTestId("keyboard-settings-no-match"))
    ).toBe(true);
  });

  it("keeps the caret in the field while a search reveals its first match", async () => {
    await renderPage();
    const input = byTestId("keyboard-settings-search") as HTMLInputElement;
    input.focus();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "sidebar");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.activeElement).toBe(input);
  });

  it("pins the search row with the panel background (stylesheet)", () => {
    const css = readFileSync("app/src/components/Settings/KeyboardSettings.css", "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\s+/g, " ");
    const at = css.indexOf(".keyboard-settings__search-bar {");
    expect(at).toBeGreaterThan(-1);
    const body = css.slice(at, css.indexOf("}", at));
    expect(body).toContain("position: sticky");
    expect(body).toMatch(/background(-color)?: var\(--/);
    expect(body).toContain("z-index: var(--z-sticky)");
  });
});

describe("revealFirstShortcut (#9778)", () => {
  /** A scroll area with a pinned search bar and a table under it. */
  function layout(groupTop: number) {
    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    const bar = document.createElement("div");
    const groups = document.createElement("div");
    const first = document.createElement("div");
    groups.appendChild(first);
    scroller.append(bar, groups);
    document.body.appendChild(scroller);
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(rect(0, 600));
    vi.spyOn(bar, "offsetHeight", "get").mockReturnValue(80);
    vi.spyOn(first, "getBoundingClientRect").mockReturnValue(rect(groupTop, groupTop + 40));
    scroller.scrollTop = 100;
    return { scroller, bar, groups };
  }

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("scrolls the first group up under the search when it is below the fold", () => {
    const { scroller, bar, groups } = layout(700);
    revealFirstShortcut(groups, bar);
    // 700 - 80: the group's top lands on the bar's bottom edge.
    expect(scroller.scrollTop).toBe(100 + 620);
  });

  it("scrolls back when the first group is hidden under the pinned search", () => {
    const { scroller, bar, groups } = layout(20);
    revealFirstShortcut(groups, bar);
    expect(scroller.scrollTop).toBe(100 - 60);
  });

  it("leaves the scroll alone when the first group is already in view", () => {
    const { scroller, bar, groups } = layout(200);
    revealFirstShortcut(groups, bar);
    expect(scroller.scrollTop).toBe(100);
  });

  it("does nothing without a table or a scroll area", () => {
    expect(() => revealFirstShortcut(null, null)).not.toThrow();
    const groups = document.createElement("div");
    expect(() => revealFirstShortcut(groups, null)).not.toThrow();
  });
});
