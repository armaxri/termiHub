/**
 * Long paths in the file browser's path bar (#5521): the middle segments fold
 * into a "…" menu so the leaf stays visible; the full path stays the tooltip.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const width = vi.hoisted(() => ({ value: null as number | null }));
vi.mock("@/hooks/useElementWidth", () => ({
  useElementWidth: () => [() => {}, width.value],
}));

import { TooltipProvider } from "@/components/ui";
import { tooltipOf } from "@/test/tooltip";
import { CollapsingBreadcrumbs } from "./FileBrowserBreadcrumbs";
import { splitForMiddleTruncation } from "@/utils/middleTruncation";
import { toDisplayPath } from "@/utils/paths";

/** Measured width of a segment: 7px per character, plus 11px for a separator. */
function segmentWidth(el: Element): number {
  return (el.textContent ?? "").length * 7 + (el.querySelector("svg") ? 11 : 0);
}

let container: HTMLDivElement;
let root: Root;
const realRect = Element.prototype.getBoundingClientRect;

function render(currentPath: string, onNavigate = vi.fn(), onCopyPath?: () => void) {
  act(() => {
    root.render(
      <TooltipProvider>
        <CollapsingBreadcrumbs
          currentPath={currentPath}
          onNavigate={onNavigate}
          onCopyPath={onCopyPath}
        />
      </TooltipProvider>
    );
  });
  return onNavigate;
}

/** Labels of the visible segments ("…" for the fold), in order. */
function visible(): string[] {
  const nav = container.querySelector('[data-testid="file-browser-current-path"]')!;
  return Array.from(nav.querySelectorAll(":scope > .file-browser__crumb-group button")).map((b) =>
    (b.textContent ?? "").trim()
  );
}

beforeEach(() => {
  width.value = null;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const w = this.classList.contains("file-browser__crumb-group") ? segmentWidth(this) : 0;
    return { width: w, height: 16, top: 0, left: 0, right: w, bottom: 16, x: 0, y: 0 } as DOMRect;
  };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = realRect;
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

const LONG_LOCAL = "/Users/arne/work/git/termiHubDev/dev2/termiHub/src/components/Sidebar";

describe("CollapsingBreadcrumbs", () => {
  it("shows every segment when the path fits", () => {
    width.value = 2000;
    render(LONG_LOCAL);
    expect(visible()).toEqual(LONG_LOCAL.split("/").map((s) => s || "/"));
  });

  it("folds the middle of a long local path and keeps the leaf and root", () => {
    width.value = 200;
    render(LONG_LOCAL);
    const shown = visible();
    expect(shown[0]).toBe("/");
    expect(shown[1]).toBe("…");
    expect(shown[shown.length - 1]).toBe("Sidebar");
    expect(shown).toContain("components");
    // No native title on the row stacks over the crumbs' own tooltips (#9874).
    const nav = container.querySelector('[data-testid="file-browser-current-path"]')!;
    expect(nav.hasAttribute("title")).toBe(false);
    // The leaf is the current location.
    expect(
      container
        .querySelector('[data-testid="file-browser-crumb-Sidebar"]')!
        .getAttribute("aria-current")
    ).toBe("location");
  });

  it("keeps the drive of a deep Windows path", () => {
    width.value = 160;
    render("C:/Users/Administrator/AppData/Local/Programs/termiHub/resources/plugins");
    const shown = visible();
    expect(shown[0]).toBe("C:");
    expect(shown[1]).toBe("…");
    expect(shown[shown.length - 1]).toBe("plugins");
  });

  it("navigates to a folded ancestor from the fold's menu", async () => {
    width.value = 200;
    const onNavigate = render(LONG_LOCAL);
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-testid="file-browser-crumb-overflow"]'
    )!;
    expect(trigger.getAttribute("aria-label")).toBe("Show collapsed folders");
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const item = document.querySelector<HTMLElement>(
      '[data-testid="file-browser-crumb-menu-arne"]'
    );
    expect(item).not.toBeNull();
    await act(async () => {
      item!.click();
    });
    expect(onNavigate).toHaveBeenCalledWith("/Users/arne");
  });

  it("renders the fold as a visible button and the root as an icon (#5624)", () => {
    width.value = 200;
    render(LONG_LOCAL);
    const trigger = container.querySelector('[data-testid="file-browser-crumb-overflow"]')!;
    expect(trigger.classList.contains("file-browser__crumb--overflow")).toBe(true);
    const rootCrumb = container.querySelector('[data-testid="file-browser-crumb-/"]')!;
    expect(rootCrumb.querySelector("svg")).not.toBeNull();
    expect(rootCrumb.getAttribute("aria-label")).toBe("Root folder (/)");
  });

  it("keeps the direct parent, middle-truncated, when it fits (#5624)", () => {
    const parent = "a-very-long-parent-folder-name";
    width.value = 200;
    render(`/home/${parent}/leaf`);
    expect(visible()).toEqual(["/", "…", parent, "leaf"]);
    const crumb = container.querySelector<HTMLElement>(
      `[data-testid="file-browser-crumb-${parent}"]`
    )!;
    // Head ellipsizes, tail stays in whole segments (#6413): "a-very-long-pa…folder-name".
    expect(crumb.querySelector(".file-browser__crumb-head")?.textContent).toBe(
      "a-very-long-parent-"
    );
    expect(crumb.querySelector(".file-browser__crumb-tail")?.textContent).toBe("folder-name");
    expect(crumb.hasAttribute("title")).toBe(false);
    expect(tooltipOf(crumb)).toBe(parent);
    const group = crumb.closest<HTMLElement>(".file-browser__crumb-group")!;
    expect(group.classList.contains("file-browser__crumb-group--truncated")).toBe(true);
    expect(group.style.maxWidth).toMatch(/px$/);
  });

  it("names a cut segment whole and lets its head draw … alone when narrow (#7247)", () => {
    const leaf = "pr-file-browser-menu";
    width.value = 120;
    render(`/home/tester/product-run/${leaf}`);
    const crumb = container.querySelector<HTMLElement>(
      `[data-testid="file-browser-crumb-${leaf}"]`
    )!;
    const tail = crumb.querySelector<HTMLElement>(".file-browser__crumb-tail");
    expect(tail).not.toBeNull();
    // Its visible text is cut, so the whole name is its accessible name and tooltip.
    expect(crumb.getAttribute("aria-label")).toBe(leaf);
    expect(crumb.hasAttribute("title")).toBe(false);
    expect(tooltipOf(crumb)).toBe(`/home/tester/product-run/${leaf}`);
    // The gap-closing hook may mark its head to draw "…" alone, never a bare stub.
    expect(tail!.dataset.bareHead).toBe("ellipsis");
    // A segment that is not cut keeps its text as its name.
    const root = container.querySelector<HTMLElement>('[data-testid="file-browser-crumb-/"]')!;
    expect(root.getAttribute("aria-label")).toBe("Root folder (/)");
  });

  it("names the full path in the fold's tooltip (#6396)", () => {
    width.value = 200;
    render(LONG_LOCAL);
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-testid="file-browser-crumb-overflow"]'
    )!;
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });
    const tip = document.querySelector('[data-testid="file-browser-crumb-overflow-tooltip"]');
    expect(tip?.textContent).toContain("Show collapsed folders");
    expect(tip?.textContent).toContain(LONG_LOCAL);
  });

  it("shows a local Windows path natively in the fold's tooltip and menu (#7186)", async () => {
    width.value = 160;
    const deep = "C:/Users/Administrator/AppData/Local/Programs/termiHub/resources/plugins";
    act(() => {
      root.render(
        <TooltipProvider>
          <CollapsingBreadcrumbs
            currentPath={deep}
            onNavigate={vi.fn()}
            formatPath={(p) => toDisplayPath(p, "windows")}
          />
        </TooltipProvider>
      );
    });
    const native = deep.replace(/\//g, "\\");
    const nav = container.querySelector('[data-testid="file-browser-current-path"]')!;
    expect(nav.hasAttribute("title")).toBe(false);
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-testid="file-browser-crumb-overflow"]'
    )!;
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });
    const tip = document.querySelector('[data-testid="file-browser-crumb-overflow-tooltip"]');
    expect(tip?.textContent).toContain(native);
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const item = document.querySelector<HTMLElement>(
      '[data-testid="file-browser-crumb-menu-Users"]'
    );
    expect(item?.hasAttribute("title")).toBe(false);
    expect(tooltipOf(item)).toBe("C:\\Users");
  });

  it("styles the fold as a control with its own hit area (#6396)", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "FileBrowserPathBar.css"),
      "utf8"
    );
    const rule =
      css.match(/\n\.file-browser__crumb\.file-browser__crumb--overflow \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/min-width:/);
    expect(rule).toMatch(/min-height:/);
    // Clear of the "›" separators on both sides.
    expect(rule).toMatch(/margin:\s*0 1px/);
    expect(css).toMatch(
      /\.file-browser__crumb\.file-browser__crumb--overflow:hover \{[^}]*background/
    );
  });

  it("marks the POSIX and the drive root alike (#6396)", () => {
    width.value = 2000;
    render("C:/Users/visual");
    expect(
      container
        .querySelector('[data-testid="file-browser-crumb-C:"]')!
        .classList.contains("file-browser__crumb--root")
    ).toBe(true);
    render("/home/visual");
    expect(
      container
        .querySelector('[data-testid="file-browser-crumb-/"]')!
        .classList.contains("file-browser__crumb--root")
    ).toBe(true);
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "FileBrowserPathBar.css"),
      "utf8"
    );
    // The drive icon takes the crumb's own colour, so it matches a "C:" label.
    expect(css).toMatch(/\.file-browser__crumb-root \{[^}]*color:\s*currentColor/);
  });

  it("copies the full path from the fold's menu (#5624)", async () => {
    width.value = 200;
    const onCopyPath = vi.fn();
    render(LONG_LOCAL, vi.fn(), onCopyPath);
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-testid="file-browser-crumb-overflow"]'
    )!;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const copy = document.querySelector<HTMLElement>(
      '[data-testid="file-browser-crumb-menu-copy-path"]'
    );
    expect(copy).not.toBeNull();
    await act(async () => {
      copy!.click();
    });
    expect(onCopyPath).toHaveBeenCalledTimes(1);
  });

  describe("a current folder wider than the row (#5833, #6387)", () => {
    /** The product run's deep path: five long folders, then a long leaf. */
    const SEGMENTS = Array.from(
      { length: 6 },
      (_, i) => `${i + 1}-a-rather-long-folder-name-for-the-path-bar-check`
    );
    const DEEP = `/home/tester/${SEGMENTS.join("/")}`;
    const LEAF = SEGMENTS[5];

    async function openFold() {
      const trigger = container.querySelector<HTMLButtonElement>(
        '[data-testid="file-browser-crumb-overflow"]'
      )!;
      await act(async () => {
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    }

    it.each([150, 200, 260])("shows the root, the fold and the cut leaf at %ipx (#6698)", (w) => {
      width.value = w;
      render(DEEP);
      // Every ancestor folds and the leaf is cut, but the "…" stays (#6698):
      // it is the in-place way back to the folded ancestors.
      expect(visible()).toEqual(["/", "…", LEAF]);
      expect(container.querySelector('[data-testid="file-browser-crumb-overflow"]')).not.toBeNull();
      const nav = container.querySelector('[data-testid="file-browser-current-path"]')!;
      expect(nav.getAttribute("data-collapsed")).toBe("7");
      const leaf = container.querySelector<HTMLElement>(
        `[data-testid="file-browser-crumb-${LEAF}"]`
      )!;
      // Middle-truncated so its end stays visible: "6-a-rather-lo…bar-check".
      const { head, tail } = splitForMiddleTruncation(LEAF);
      expect(tail).not.toBe("");
      expect(leaf.textContent).toBe(LEAF);
      expect(leaf.querySelector(".file-browser__crumb-head")?.textContent).toBe(head);
      expect(leaf.querySelector(".file-browser__crumb-tail")?.textContent).toBe(tail);
      // The cut leaf carries the full path as its own tooltip.
      expect(tooltipOf(leaf)).toBe(DEEP);
      expect(leaf.getAttribute("aria-current")).toBe("location");
      const group = leaf.closest<HTMLElement>(".file-browser__crumb-group")!;
      expect(group.classList.contains("file-browser__crumb-group--leaf")).toBe(true);
      expect(group.style.maxWidth).toBe("");
    });

    it("leaves a leaf that fits whole, without a tooltip of its own", () => {
      width.value = 800;
      render(DEEP);
      const leaf = container.querySelector<HTMLElement>(
        `[data-testid="file-browser-crumb-${LEAF}"]`
      )!;
      expect(leaf.querySelector(".file-browser__crumb-head")).toBeNull();
      expect(tooltipOf(leaf)).toBeNull();
    });

    it("keeps nearer ancestors beside a long leaf when there is room", () => {
      width.value = 800;
      render(DEEP);
      const shown = visible();
      expect(shown[shown.length - 1]).toBe(LEAF);
      expect(shown).toContain("…");
      expect(shown.length).toBeGreaterThan(2);
    });

    it("lists every folded folder in the '…' menu and navigates to it", async () => {
      // Room for the root, "…", the whole leaf and a middle-truncated parent.
      width.value = 470;
      const onNavigate = render(DEEP);
      await openFold();
      const items = Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid^="file-browser-crumb-menu-"]')
      ).map((el) => el.dataset.testid);
      // The root stays in the row beside the fold, so the menu starts below it.
      expect(items).toEqual([
        "file-browser-crumb-menu-home",
        "file-browser-crumb-menu-tester",
        ...SEGMENTS.slice(0, 4).map((s) => `file-browser-crumb-menu-${s}`),
      ]);
      await act(async () => {
        document
          .querySelector<HTMLElement>(`[data-testid="file-browser-crumb-menu-${SEGMENTS[3]}"]`)!
          .click();
      });
      expect(onNavigate).toHaveBeenCalledWith(`/home/tester/${SEGMENTS.slice(0, 4).join("/")}`);
    });

    it("drops the root too when not even a minimum leaf fits beside it", () => {
      width.value = 80;
      render(DEEP);
      expect(visible()).toEqual([LEAF]);
    });

    it("folds the root rather than cut a leaf that fits beside the fold (#8119)", () => {
      // The whole leaf and "…" fit (379), the root beside them does not (397):
      // the root gives way and the leaf stays whole.
      width.value = 385;
      render(DEEP);
      expect(visible()).toEqual(["…", LEAF]);
      const leaf = container.querySelector<HTMLElement>(
        `[data-testid="file-browser-crumb-${LEAF}"]`
      )!;
      expect(leaf.querySelector(".file-browser__crumb-tail")).toBeNull();
      expect(tooltipOf(leaf)).toBeNull();
    });

    it("navigates to the root from the '…' menu", async () => {
      // A short leaf and "…" fit, but not a root beside a minimum-width leaf.
      width.value = 55;
      const onNavigate = render(`${DEEP}/ab`);
      expect(visible()).toEqual(["…", "ab"]);
      await openFold();
      await act(async () => {
        document.querySelector<HTMLElement>('[data-testid="file-browser-crumb-menu-/"]')!.click();
      });
      expect(onNavigate).toHaveBeenCalledWith("/");
    });

    it("puts no native tooltip on the row around the crumbs (#9874)", () => {
      width.value = 150;
      render(DEEP);
      const nav = container.querySelector('[data-testid="file-browser-current-path"]')!;
      expect(nav.hasAttribute("title")).toBe(false);
    });

    it("styles the rendered leaf to end in an ellipsis on one line, never to wrap", () => {
      const css = readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), "FileBrowserPathBar.css"),
        "utf8"
      );
      const rule = (selector: string) =>
        css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*]/g, "\\$&")} \\{([^}]*)\\}`))?.[1];
      const crumb = rule(".file-browser__crumb")!;
      expect(crumb).toMatch(/white-space:\s*nowrap/);
      expect(crumb).toMatch(/text-overflow:\s*ellipsis/);
      expect(crumb).toMatch(/overflow:\s*hidden/);
      expect(crumb).toMatch(/min-width:\s*0/);
      // The rendered button and the measuring span must space letters alike.
      expect(crumb).toMatch(/letter-spacing:\s*inherit/);
      expect(rule(".file-browser__crumb-group--leaf")).toMatch(/flex-shrink:\s*1/);
      // Nothing re-enables wrapping on the leaf (#5833's clamp is gone).
      expect(css).not.toMatch(/overflow-wrap:\s*anywhere/);
      expect(css).not.toMatch(/line-clamp/);
      expect(css).not.toMatch(/white-space:\s*normal/);
    });
  });
  describe("a short current folder at the minimum width (#8119)", () => {
    /** The product run's long-path step: deep long folders, a short leaf. */
    const PATH = `/Users/tester/breadcrumb-deep/${Array.from(
      { length: 5 },
      (_, i) => `${i + 1}-a-rather-long-folder-name-for-the-path-bar-check`
    ).join("/")}/breadcrumb-leaf`;
    const LEAF = "breadcrumb-leaf";

    /** Separators rendered before the first visible segment (none expected). */
    function leadingSeparator(): boolean {
      const nav = container.querySelector('[data-testid="file-browser-current-path"]')!;
      const first = nav.querySelector(":scope > .file-browser__crumb-group");
      return !!first?.querySelector(":scope > .file-browser__crumb-sep");
    }

    function leafIsWhole(): boolean {
      const leaf = container.querySelector<HTMLElement>(
        `[data-testid="file-browser-crumb-${LEAF}"]`
      )!;
      return leaf.querySelector(".file-browser__crumb-tail") === null && leaf.textContent === LEAF;
    }

    it("keeps root, fold and the whole leaf when all three fit", () => {
      // "/" 18 + "…" 18 + leaf 116 = 152.
      width.value = 160;
      render(PATH);
      expect(visible()).toEqual(["/", "…", LEAF]);
      expect(leafIsWhole()).toBe(true);
    });

    it("folds the drive first, keeping the fold and the whole leaf", () => {
      width.value = 140;
      render(PATH);
      expect(visible()).toEqual(["…", LEAF]);
      expect(leafIsWhole()).toBe(true);
      expect(leadingSeparator()).toBe(false);
    });

    it("drops the fold next and never cuts a leaf that fits the row", () => {
      width.value = 120;
      render(PATH);
      expect(visible()).toEqual([LEAF]);
      expect(leafIsWhole()).toBe(true);
      // Nothing precedes the leaf, so no stray "›" either.
      expect(leadingSeparator()).toBe(false);
      // No native title on the row stacks over the leaf's own (#9874).
      const nav = container.querySelector('[data-testid="file-browser-current-path"]')!;
      expect(nav.hasAttribute("title")).toBe(false);
    });

    it("cuts the leaf only once it is wider than the row on its own", () => {
      // Leaf 116 > 100: it is cut, and keeps the fold (and the root) beside a
      // minimum-width leaf (#6698).
      width.value = 100;
      render(PATH);
      expect(visible()).toEqual(["/", "…", LEAF]);
      expect(leafIsWhole()).toBe(false);
      // Too narrow for "…" beside a minimum leaf: the leaf has the row alone.
      width.value = 70;
      render(`${PATH}/`);
      expect(visible()).toEqual([LEAF]);
      expect(leafIsWhole()).toBe(false);
      expect(leadingSeparator()).toBe(false);
    });
  });
});
