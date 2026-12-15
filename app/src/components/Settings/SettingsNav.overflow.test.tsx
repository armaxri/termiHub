import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  Settings,
  Terminal,
  Shield,
  Puzzle,
  HardDrive,
  Keyboard,
  type LucideIcon,
} from "lucide-react";
import { SettingsNav } from "./SettingsNav";
import { fitCount } from "./useStripFit";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import { checkA11y } from "@/test/axe";

/** The compact strip's More menu (#6389). */

type CatId = "general" | "terminal" | "security" | "plugins" | "portable" | "keyboard";

const categories: { id: CatId; label: string }[] = [
  { id: "general", label: "General" },
  { id: "terminal", label: "Terminal" },
  { id: "security", label: "Security" },
  { id: "plugins", label: "Plugins" },
  { id: "portable", label: "Portable mode" },
  { id: "keyboard", label: "Keyboard" },
];

const iconMap: Record<CatId, LucideIcon> = {
  general: Settings,
  terminal: Terminal,
  security: Shield,
  plugins: Puzzle,
  portable: HardDrive,
  keyboard: Keyboard,
};

/** Every compact icon (tab or More) is this wide in the fake layout. */
const ITEM = 40;
/** The active tab's label (with its gap) is this wide in the fake layout; 0 = no layout. */
let labelWidth = 0;

let container: HTMLDivElement;
let root: Root;
let ro: ResizeObserverMock;
let offsetWidth: PropertyDescriptor | undefined;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function render(active: CatId, onChange = vi.fn(), highlighted?: Set<CatId>) {
  act(() => {
    root.render(
      <SettingsNav<CatId>
        categories={categories}
        iconMap={iconMap}
        activeCategory={active}
        onCategoryChange={onChange}
        highlightedCategories={highlighted}
        isCompact
      />
    );
  });
  return onChange;
}

/** Ids of the tabs the strip shows (not moved into More). */
function shownTabs(): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]'))
    .filter((tab) => !tab.hidden)
    .map((tab) => tab.dataset.testid!.replace("settings-nav-", ""));
}

async function openMore(): Promise<void> {
  const more = q("settings-more-categories")!;
  await act(async () => {
    more.focus();
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  for (let i = 0; i < 20 && !q("settings-more-category-keyboard"); i++) {
    await act(async () => {
      await nextFrame();
    });
  }
}

function press(el: HTMLElement, key: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

beforeEach(() => {
  ro = installResizeObserverMock();
  offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.classList.contains("settings-nav__label-measure")) return labelWidth;
      if (this.classList.contains("settings-nav__item--labelled")) return ITEM + labelWidth;
      return this.classList.contains("settings-nav__item") && !this.hidden ? ITEM : 0;
    },
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  labelWidth = 0;
  act(() => root.unmount());
  container.remove();
  if (offsetWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", offsetWidth);
  ro.restore();
});

describe("fitCount", () => {
  it("shows every item when all fit, with no More button", () => {
    expect(fitCount(6, 240, 40)).toBe(6);
    expect(fitCount(6, 239.6, 40)).toBe(6);
  });

  it("shows as many whole items as fit beside the More button", () => {
    expect(fitCount(6, 239, 40)).toBe(4);
    expect(fitCount(6, 175, 40)).toBe(3);
    expect(fitCount(6, 30, 40)).toBe(0);
  });

  it("shows every item while the width is unknown", () => {
    expect(fitCount(6, 0, 40)).toBe(6);
    expect(fitCount(6, 200, 0)).toBe(6);
  });
});

describe("SettingsNav compact strip overflow (#6389)", () => {
  it("shows every icon and no More button when they all fit", () => {
    render("general");
    ro.resize(6 * ITEM);
    expect(shownTabs()).toEqual(categories.map((c) => c.id));
    expect(q("settings-more-categories")).toBeNull();
  });

  it("splits whole icons from a More menu that lists the rest with labels", async () => {
    render("general");
    ro.resize(175);
    expect(shownTabs()).toEqual(["general", "terminal", "security"]);
    // The rest stay in the tab list, hidden, so it still names every category.
    expect(q("settings-nav-portable")?.hidden).toBe(true);
    expect(q("settings-nav-portable")?.dataset.navOverflow).toBe("true");
    const more = q("settings-more-categories")!;
    expect(more.getAttribute("aria-label")).toBe("More categories");
    expect(more.dataset.active).toBeUndefined();

    await openMore();
    const items = Array.from(
      document.querySelectorAll<HTMLElement>("[data-testid^=settings-more-category-]")
    );
    expect(items.map((el) => el.textContent)).toEqual(["Plugins", "Portable mode", "Keyboard"]);
    expect(items.every((el) => el.querySelector("svg"))).toBe(true);
  });

  it("opens a category picked from the More menu", async () => {
    const onChange = render("general");
    ro.resize(175);
    await openMore();
    act(() => q("settings-more-category-portable")!.click());
    expect(onChange).toHaveBeenCalledWith("portable");
  });

  it("marks More as selected while the open category has no room in the strip", () => {
    render("portable");
    ro.resize(70); // room for More alone
    expect(shownTabs()).toEqual([]);
    const more = q("settings-more-categories")!;
    expect(more.dataset.active).toBe("true");
    expect(more.classList.contains("settings-nav__item--active")).toBe(true);
    expect(more.getAttribute("aria-label")).toBe("More categories (Portable mode open)");
  });

  it("dims More during a search unless its menu holds a match", () => {
    render("general", vi.fn(), new Set<CatId>(["general"]));
    ro.resize(175);
    expect(q("settings-more-categories")?.classList).toContain("settings-nav__item--dimmed");
    render("general", vi.fn(), new Set<CatId>(["keyboard"]));
    expect(q("settings-more-categories")?.classList).not.toContain("settings-nav__item--dimmed");
  });

  it("names each icon-only tab by its label", () => {
    render("general");
    ro.resize(175);
    expect(q("settings-nav-terminal")?.getAttribute("aria-label")).toBe("Terminal");
  });

  it("keeps the focus on the active tab when an arrow key opens a category from More", () => {
    const onChange = vi.fn();
    render("terminal", onChange);
    ro.resize(175);
    const tab = q("settings-nav-terminal")!;
    act(() => tab.focus());
    press(tab, "ArrowRight");
    expect(onChange).toHaveBeenLastCalledWith("security");
    render("security", onChange);
    press(q("settings-nav-security")!, "ArrowRight");
    expect(onChange).toHaveBeenLastCalledWith("plugins");
    render("plugins", onChange);
    // Plugins is promoted into the strip's last slot and takes the focus.
    expect(document.activeElement).toBe(q("settings-nav-plugins"));
  });

  it("moves the focus onto More when the open category has no room in the strip", () => {
    const onChange = vi.fn();
    render("general", onChange);
    ro.resize(70);
    const more = q("settings-more-categories")!;
    act(() => more.focus());
    press(more, "ArrowRight");
    expect(onChange).toHaveBeenLastCalledWith("terminal");
    render("terminal", onChange);
    expect(document.activeElement).toBe(more);
  });

  it("moves through the categories with Left/Right on More, back onto a tab", () => {
    const onChange = vi.fn();
    render("general", onChange);
    ro.resize(175);
    const more = q("settings-more-categories")!;
    act(() => more.focus());
    press(more, "ArrowRight");
    expect(onChange).toHaveBeenLastCalledWith("terminal");
    press(more, "ArrowLeft");
    expect(onChange).toHaveBeenLastCalledWith("keyboard");
    render("terminal", onChange);
    expect(document.activeElement).toBe(q("settings-nav-terminal"));
  });

  it("keeps More in the Tab order and the hidden active tab out of it", () => {
    render("portable");
    ro.resize(70);
    expect(q("settings-more-categories")?.tabIndex).toBe(0);
    expect(shownTabs().every((id) => q(`settings-nav-${id}`)?.tabIndex === -1)).toBe(true);
  });

  it("has no axe violations with the More button", async () => {
    render("portable");
    ro.resize(175);
    await checkA11y(container);
  });
});

describe("SettingsNav compact strip polish (#6399)", () => {
  it("promotes the open category from More into the strip's last slot", async () => {
    render("portable");
    ro.resize(175);
    expect(shownTabs()).toEqual(["general", "terminal", "portable"]);
    // The strip carries the selection; More does not stand in for it.
    const more = q("settings-more-categories")!;
    expect(more.dataset.active).toBeUndefined();
    expect(more.classList.contains("settings-nav__item--active")).toBe(false);
    expect(q("settings-nav-portable")?.classList).toContain("settings-nav__item--active");
    // The menu still lists it in its place, ticked, and the tab it displaced.
    await openMore();
    const items = Array.from(
      document.querySelectorAll<HTMLElement>("[data-testid^=settings-more-category-]")
    );
    expect(items.map((el) => el.textContent)).toEqual([
      "Security",
      "Plugins",
      "Portable mode",
      "Keyboard",
    ]);
    const active = q("settings-more-category-portable")!;
    expect(active.getAttribute("aria-checked")).toBe("true");
    expect(active.classList).toContain("settings-nav__more-item--active");
    expect(q("settings-more-category-plugins")?.classList).not.toContain(
      "settings-nav__more-item--active"
    );
  });

  it("names the active tab in text when its label fits", () => {
    labelWidth = 60;
    render("terminal");
    ro.resize(6 * ITEM + 60);
    const tab = q("settings-nav-terminal")!;
    expect(tab.classList).toContain("settings-nav__item--labelled");
    expect(shownTabs()).toEqual(categories.map((c) => c.id));
    expect(q("settings-nav-general")?.classList).not.toContain("settings-nav__item--labelled");
  });

  it("drops the label rather than squeeze the strip into a few icons", () => {
    labelWidth = 60;
    render("terminal");
    ro.resize(250);
    expect(q("settings-nav-terminal")?.classList).not.toContain("settings-nav__item--labelled");
    expect(shownTabs()).toEqual(categories.map((c) => c.id));
  });

  it("shows no label during a search, when the matches stand out instead", () => {
    labelWidth = 60;
    render("terminal", vi.fn(), new Set<CatId>(["terminal"]));
    ro.resize(6 * ITEM + 60);
    expect(q("settings-nav-terminal")?.classList).not.toContain("settings-nav__item--labelled");
  });

  it("shows an icon's name in a tooltip when the keyboard focuses it", async () => {
    const onChange = vi.fn();
    render("general", onChange);
    ro.resize(175);
    const tab = q("settings-nav-general")!;
    act(() => tab.focus());
    press(tab, "ArrowRight");
    render("terminal", onChange);
    expect(document.activeElement).toBe(q("settings-nav-terminal"));
    for (let i = 0; i < 10 && !document.querySelector('[role="tooltip"]'); i++) {
      await act(async () => {
        await nextFrame();
      });
    }
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Terminal");
  });

  it("undims More when a search matches only a category in it", async () => {
    render("general", vi.fn(), new Set<CatId>(["portable"]));
    ro.resize(175);
    expect(q("settings-more-categories")?.classList).not.toContain("settings-nav__item--dimmed");
    await openMore();
    expect(q("settings-more-category-portable")?.classList).not.toContain(
      "settings-nav__more-item--dimmed"
    );
    expect(q("settings-more-category-plugins")?.classList).toContain(
      "settings-nav__more-item--dimmed"
    );
  });

  it("has no axe violations with a promoted, labelled tab", async () => {
    labelWidth = 60;
    render("portable");
    ro.resize(300);
    await checkA11y(container);
  });
});
