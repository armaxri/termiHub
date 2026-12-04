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
      return this.classList.contains("settings-nav__item") && !this.hidden ? ITEM : 0;
    },
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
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

  it("marks More as selected while the open category is in it", async () => {
    render("portable");
    ro.resize(175);
    const more = q("settings-more-categories")!;
    expect(more.dataset.active).toBe("true");
    expect(more.classList.contains("settings-nav__item--active")).toBe(true);
    expect(more.getAttribute("aria-label")).toBe("More categories (Portable mode open)");
    await openMore();
    expect(q("settings-more-category-portable")?.getAttribute("aria-checked")).toBe("true");
    expect(q("settings-more-category-plugins")?.getAttribute("aria-checked")).toBe("false");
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

  it("moves the focus onto More when an arrow key opens a category in it", () => {
    const onChange = vi.fn();
    render("security", onChange);
    ro.resize(175);
    const tab = q("settings-nav-security")!;
    act(() => tab.focus());
    press(tab, "ArrowRight");
    expect(onChange).toHaveBeenLastCalledWith("plugins");
    render("plugins", onChange);
    expect(document.activeElement).toBe(q("settings-more-categories"));
  });

  it("moves through the categories with Left/Right on More, back onto a tab", () => {
    const onChange = vi.fn();
    render("plugins", onChange);
    ro.resize(175);
    const more = q("settings-more-categories")!;
    act(() => more.focus());
    press(more, "ArrowRight");
    expect(onChange).toHaveBeenLastCalledWith("portable");
    press(more, "ArrowLeft");
    expect(onChange).toHaveBeenLastCalledWith("security");
    render("security", onChange);
    expect(document.activeElement).toBe(q("settings-nav-security"));
  });

  it("keeps More in the Tab order and the hidden active tab out of it", () => {
    render("portable");
    ro.resize(175);
    expect(q("settings-more-categories")?.tabIndex).toBe(0);
    expect(shownTabs().every((id) => q(`settings-nav-${id}`)?.tabIndex === -1)).toBe(true);
  });

  it("has no axe violations with the More button", async () => {
    render("portable");
    ro.resize(175);
    await checkA11y(container);
  });
});
