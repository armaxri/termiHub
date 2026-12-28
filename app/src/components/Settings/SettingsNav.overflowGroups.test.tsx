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
  History,
  type LucideIcon,
} from "lucide-react";
import { SettingsNav, type SettingsNavGroup } from "./SettingsNav";
import { stripLayout } from "./useStripFit";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import { checkA11y } from "@/test/axe";

/** The compact strip overflows whole groups and heads them in More (#9838). */

type CatId = "general" | "keyboard" | "terminal" | "sessions" | "security" | "plugins" | "portable";

const categories: { id: CatId; label: string }[] = [
  { id: "general", label: "General" },
  { id: "keyboard", label: "Keyboard" },
  { id: "terminal", label: "Terminal" },
  { id: "sessions", label: "Sessions" },
  { id: "security", label: "Passwords" },
  { id: "plugins", label: "Plugins" },
  { id: "portable", label: "Portable mode" },
];

const iconMap: Record<CatId, LucideIcon> = {
  general: Settings,
  keyboard: Keyboard,
  terminal: Terminal,
  sessions: History,
  security: Shield,
  plugins: Puzzle,
  portable: HardDrive,
};

const groups: SettingsNavGroup<CatId>[] = [
  { id: "basics", label: "Basics", categories: ["general", "keyboard"] },
  { id: "term", label: "Terminal", categories: ["terminal", "sessions"] },
  { id: "security", label: "Security and data", categories: ["security"] },
  { id: "advanced", label: "Advanced", categories: ["plugins", "portable"], collapsible: true },
];

/** Every compact icon (tab or More) is this wide in the fake layout. */
const ITEM = 40;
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
        groups={groups}
        activeCategory={active}
        onCategoryChange={onChange}
        highlightedCategories={highlighted}
        attention={{ portable: { tone: "notice", label: "Needs a look" } }}
        isCompact
      />
    );
  });
  return onChange;
}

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
  for (let i = 0; i < 20 && !document.querySelector(".ui-menu__content"); i++) {
    await act(async () => {
      await nextFrame();
    });
  }
}

/** The open menu as lines: `# Heading` for a group label, `-` for a separator, else a row id. */
function menuOutline(): string[] {
  const content = document.querySelector(".ui-menu__content")!;
  return Array.from(
    content.querySelectorAll<HTMLElement>(
      ".ui-menu__label, .ui-menu__separator, [data-testid^=settings-more-category-]:not([data-testid$=-dot])"
    )
  ).map((el) => {
    if (el.classList.contains("ui-menu__label")) return `# ${el.textContent}`;
    if (el.classList.contains("ui-menu__separator")) return "-";
    return el.dataset.testid!.replace("settings-more-category-", "");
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

describe("stripLayout by group (#9838)", () => {
  // Groups of 7, 3, 4 items: they end after items 7, 10 and 14.
  const ends = [7, 10, 14];
  const shownIds = (shown: boolean[]) => shown.flatMap((s, i) => (s ? [i] : []));

  it("fills the strip with whole groups and puts the rest in the menu", () => {
    // Nine slots beside More: the first group (7) fits, the second (3) does not.
    const layout = stripLayout(14, 0, 10 * 40, 40, 0, ends);
    expect(shownIds(layout.shown)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(layout.menu).toEqual([7, 8, 9, 10, 11, 12, 13]);
  });

  it("shows two groups when both fit whole", () => {
    const layout = stripLayout(14, 0, 11 * 40, 40, 0, ends);
    expect(shownIds(layout.shown)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(layout.menu).toEqual([10, 11, 12, 13]);
  });

  it("shows the active category from the menu in a spare slot, keeping its menu row", () => {
    const layout = stripLayout(14, 12, 10 * 40, 40, 0, ends);
    expect(shownIds(layout.shown)).toEqual([0, 1, 2, 3, 4, 5, 6, 12]);
    expect(layout.menu).toEqual([7, 8, 9, 10, 11, 12, 13]);
  });

  it("moves the last whole group into the menu when the active one needs its slot", () => {
    // Exactly ten slots: groups 1 and 2 fill them, so the active item from
    // group 3 needs one and group 2 goes into the menu whole.
    const layout = stripLayout(14, 12, 11 * 40, 40, 0, ends);
    expect(shownIds(layout.shown)).toEqual([0, 1, 2, 3, 4, 5, 6, 12]);
    expect(layout.menu).toEqual([7, 8, 9, 10, 11, 12, 13]);
  });

  it("splits item by item only when not even the first group fits", () => {
    const layout = stripLayout(14, 0, 5 * 40, 40, 0, ends);
    expect(shownIds(layout.shown)).toEqual([0, 1, 2, 3]);
    expect(layout.menu).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  });

  it("names the active tab when a whole group still fits beside its label", () => {
    // Nine slots unlabelled show one group (7); with a 60px label 7 still fit.
    const layout = stripLayout(14, 3, 10 * 40, 40, 60, ends);
    expect(layout.labelled).toBe(true);
    expect(shownIds(layout.shown)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("names the active tab even when its label moves a group into the menu", () => {
    const layout = stripLayout(14, 3, 11 * 40, 40, 60, ends);
    expect(layout.labelled).toBe(true);
    expect(shownIds(layout.shown)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("drops the label when not even one group would fit beside it", () => {
    const layout = stripLayout(14, 3, 11 * 40, 40, 200, ends);
    expect(layout.labelled).toBe(false);
    expect(shownIds(layout.shown)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("splits by item without group ends, as the connection editor does", () => {
    const layout = stripLayout(14, 0, 10 * 40, 40, 0);
    expect(shownIds(layout.shown)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });
});

describe("SettingsNav compact strip with groups (#9838)", () => {
  it("never splits a group between the strip and the More menu", () => {
    render("general");
    // Four slots beside More: Basics (2) and Terminal (2) fit whole.
    ro.resize(5 * ITEM);
    expect(shownTabs()).toEqual(["general", "keyboard", "terminal", "sessions"]);
  });

  it("heads the More menu's rows with the wide nav's groups, in its order", async () => {
    render("general");
    ro.resize(4 * ITEM);
    expect(shownTabs()).toEqual(["general", "keyboard"]);
    await openMore();
    expect(menuOutline()).toEqual([
      "# Terminal",
      "terminal",
      "sessions",
      "-",
      "# Security and data",
      "security",
      "-",
      "# Advanced",
      "plugins",
      "portable",
    ]);
  });

  it("labels each menu group by its heading for screen readers", async () => {
    render("general");
    ro.resize(4 * ITEM);
    await openMore();
    const row = q("settings-more-category-portable")!;
    const group = row.closest('[role="group"]')!;
    const labelId = group.getAttribute("aria-labelledby")!;
    expect(document.getElementById(labelId)?.textContent).toBe("Advanced");
  });

  it("keeps the tick, the attention dot and search dimming in grouped rows", async () => {
    render("portable", vi.fn(), new Set<CatId>(["sessions"]));
    ro.resize(4 * ITEM);
    await openMore();
    expect(q("settings-more-category-portable")?.getAttribute("aria-checked")).toBe("true");
    expect(q("settings-more-category-portable-dot")).not.toBeNull();
    expect(q("settings-more-category-sessions")?.classList).not.toContain(
      "settings-nav__more-item--dimmed"
    );
    expect(q("settings-more-category-plugins")?.classList).toContain(
      "settings-nav__more-item--dimmed"
    );
  });

  it("opens a category picked from a grouped row", async () => {
    const onChange = render("general");
    ro.resize(4 * ITEM);
    await openMore();
    act(() => q("settings-more-category-security")!.click());
    expect(onChange).toHaveBeenCalledWith("security");
  });

  it("moves through the menu rows with the arrow keys, skipping headings", async () => {
    render("general");
    ro.resize(4 * ITEM);
    await openMore();
    const first = q("settings-more-category-terminal")!;
    act(() => first.focus());
    // Radix moves the roving focus on a timer after the key: run it inside
    // act(), so its state update is not reported as outside act().
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const down = (el: Element) =>
        act(() => {
          el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
          vi.runOnlyPendingTimers();
        });
      down(first);
      expect(document.activeElement).toBe(q("settings-more-category-sessions"));
      down(document.activeElement!);
      expect(document.activeElement).toBe(q("settings-more-category-security"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("has no axe violations with the grouped menu open", async () => {
    render("general");
    ro.resize(4 * ITEM);
    await openMore();
    await checkA11y(document.body);
  });
});
