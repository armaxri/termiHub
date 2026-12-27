import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Settings, Terminal, Shield, type LucideIcon } from "lucide-react";
import { SettingsNav } from "./SettingsNav";

type CatId = "general" | "terminal" | "safety";

const categories = [
  { id: "general", label: "General" },
  { id: "terminal", label: "Terminal" },
  { id: "safety", label: "Safety" },
];

const iconMap: Record<CatId, LucideIcon> = {
  general: Settings,
  terminal: Terminal,
  safety: Shield,
};

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function render(
  activeCategory: CatId,
  onChange = vi.fn(),
  extras: { highlighted?: Set<CatId>; isCompact?: boolean; ariaLabel?: string } = {}
) {
  act(() => {
    root.render(
      <SettingsNav<CatId>
        categories={categories}
        iconMap={iconMap}
        activeCategory={activeCategory}
        onCategoryChange={onChange}
        highlightedCategories={extras.highlighted}
        isCompact={extras.isCompact ?? false}
        ariaLabel={extras.ariaLabel}
      />
    );
  });
  return onChange;
}

describe("SettingsNav", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders a tab per category with its label", () => {
    render("general");
    const tabs = container.querySelectorAll('[role="tab"]');
    expect(tabs).toHaveLength(3);
    expect(query("settings-nav-general")?.textContent).toContain("General");
    expect(query("settings-nav-terminal")?.textContent).toContain("Terminal");
    expect(query("settings-nav-safety")?.textContent).toContain("Safety");
  });

  it("names the tab list Settings categories by default", () => {
    render("general");
    expect(container.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe(
      "Settings categories"
    );
  });

  it.each([false, true])("names the tab list after its host (compact: %s)", (isCompact) => {
    render("general", vi.fn(), { isCompact, ariaLabel: "Connection editor pages" });
    expect(container.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe(
      "Connection editor pages"
    );
  });

  it("marks only the active category selected and focusable", () => {
    render("terminal");
    const active = query("settings-nav-terminal");
    const other = query("settings-nav-general");
    expect(active?.getAttribute("aria-selected")).toBe("true");
    expect(active?.className).toContain("settings-nav__item--active");
    expect(active?.getAttribute("tabindex")).toBe("0");
    expect(other?.getAttribute("aria-selected")).toBe("false");
    expect(other?.getAttribute("tabindex")).toBe("-1");
  });

  it("invokes onCategoryChange with the clicked category id", () => {
    const onChange = render("general");
    act(() => query("settings-nav-safety")?.click());
    expect(onChange).toHaveBeenCalledWith("safety");
  });

  it("dims categories absent from the highlighted set", () => {
    render("general", vi.fn(), { highlighted: new Set<CatId>(["general"]) });
    expect(query("settings-nav-general")?.className).not.toContain("settings-nav__item--dimmed");
    expect(query("settings-nav-terminal")?.className).toContain("settings-nav__item--dimmed");
  });

  it("dims nothing when no highlighted set is given", () => {
    render("general");
    expect(query("settings-nav-terminal")?.className).not.toContain("settings-nav__item--dimmed");
  });

  it("is a tablist div, not a nav landmark playing a tablist (#6190)", () => {
    render("general");
    const list = query("settings-category-nav")!;
    expect(list.tagName).toBe("DIV");
    expect(list.getAttribute("role")).toBe("tablist");
    expect(container.querySelector("nav")).toBeNull();
  });

  it("adds the compact modifier class when compact", () => {
    render("general", vi.fn(), { isCompact: true });
    expect(query("settings-category-nav")?.className).toContain("settings-nav--compact");
  });

  it("puts the compact tab list in a strip that does not scroll (#6389)", () => {
    render("general", vi.fn(), { isCompact: true });
    const strip = query("settings-category-strip");
    expect(strip?.contains(query("settings-category-nav"))).toBe(true);
    expect(query("settings-category-nav")?.classList.contains("scrollbar-in-layout")).toBe(false);
  });

  /** Presses `key` on the focused (active) tab, where the arrows live (#6190). */
  function pressKey(key: string) {
    const tab = container.querySelector('[role="tab"][aria-selected="true"]');
    act(() => {
      tab?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  }

  it("ArrowDown moves to the next category", () => {
    const onChange = render("general");
    pressKey("ArrowDown");
    expect(onChange).toHaveBeenCalledWith("terminal");
  });

  it("ArrowUp wraps from the first to the last category", () => {
    const onChange = render("general");
    pressKey("ArrowUp");
    expect(onChange).toHaveBeenCalledWith("safety");
  });

  it("ArrowDown wraps from the last to the first category", () => {
    const onChange = render("safety");
    pressKey("ArrowDown");
    expect(onChange).toHaveBeenCalledWith("general");
  });

  it("ArrowRight/ArrowLeft mirror Down/Up", () => {
    const onChange = render("terminal");
    pressKey("ArrowRight");
    expect(onChange).toHaveBeenLastCalledWith("safety");
    pressKey("ArrowLeft");
    expect(onChange).toHaveBeenLastCalledWith("general");
  });

  it("ignores unrelated keys", () => {
    const onChange = render("general");
    pressKey("Enter");
    expect(onChange).not.toHaveBeenCalled();
  });
});
