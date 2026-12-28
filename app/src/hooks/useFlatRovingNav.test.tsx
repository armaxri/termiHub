import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useFlatRovingNav, FlatRovingNav } from "./useFlatRovingNav";
import type { TreeSelectionResult } from "./useTreeSelection";

interface Item {
  name: string;
}

const ITEMS: Item[] = [
  { name: "alpha" },
  { name: "apple" },
  { name: "banana" },
  { name: "cherry" },
];

/**
 * Minimal list harness mirroring how a flat sidebar wires the hook: a keydown
 * container plus roving-tabindex rows whose props flow through getItemProps.
 */
function Harness({ items, onActivate }: { items: Item[]; onActivate: (item: Item) => void }) {
  const nav = useFlatRovingNav<Item, HTMLButtonElement>(items, (i) => i.name, onActivate);
  navRef = nav;
  return (
    <div data-testid="list" role="tree" onKeyDown={nav.onKeyDown}>
      {items.map((item, index) => {
        const { ref, ...props } = nav.getItemProps(index);
        return (
          <button key={item.name} ref={ref} data-testid={`row-${item.name}`} {...props}>
            {item.name}
          </button>
        );
      })}
    </div>
  );
}

let navRef: FlatRovingNav<HTMLButtonElement>;

/**
 * A list with a multi-selection and a text field among its rows, as the
 * new-folder field sits inside the Workspaces / Services / Automations trees.
 */
function FieldHarness({ items, selection }: { items: Item[]; selection: TreeSelectionResult }) {
  const nav = useFlatRovingNav<Item, HTMLButtonElement>(items, (i) => i.name, vi.fn(), {
    select: { selection, idOf: (i) => i.name },
  });
  navRef = nav;
  return (
    <div data-testid="list" role="tree" onKeyDown={nav.onKeyDown}>
      {items.map((item, index) => {
        const { ref, ...props } = nav.getItemProps(index);
        return (
          <button key={item.name} ref={ref} data-testid={`row-${item.name}`} {...props}>
            {item.name}
          </button>
        );
      })}
      <input data-testid="field" aria-label="Folder name" />
      <div data-testid="editable" contentEditable suppressContentEditableWarning />
    </div>
  );
}

describe("useFlatRovingNav", () => {
  let container: HTMLDivElement;
  let root: Root;

  function press(key: string, opts: Partial<KeyboardEventInit> = {}) {
    const list = container.querySelector('[data-testid="list"]') as HTMLElement;
    act(() => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...opts }));
    });
  }

  function render(items: Item[], onActivate: (item: Item) => void) {
    act(() => {
      root.render(<Harness items={items} onActivate={onActivate} />);
    });
  }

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

  it("starts with the first row active (tabIndex 0)", () => {
    render(ITEMS, vi.fn());
    expect(navRef.activeIndex).toBe(0);
    expect(navRef.getItemProps(0).tabIndex).toBe(0);
    expect(navRef.getItemProps(1).tabIndex).toBe(-1);
  });

  it("moves the active row with ArrowDown/ArrowUp and focuses it", () => {
    render(ITEMS, vi.fn());
    press("ArrowDown");
    expect(navRef.activeIndex).toBe(1);
    expect(document.activeElement).toBe(container.querySelector('[data-testid="row-apple"]'));
    press("ArrowUp");
    expect(navRef.activeIndex).toBe(0);
  });

  it("jumps to the ends with Home/End", () => {
    render(ITEMS, vi.fn());
    press("End");
    expect(navRef.activeIndex).toBe(ITEMS.length - 1);
    press("Home");
    expect(navRef.activeIndex).toBe(0);
  });

  it("activates the focused row on Enter", () => {
    const onActivate = vi.fn();
    render(ITEMS, onActivate);
    press("ArrowDown");
    press("Enter");
    expect(onActivate).toHaveBeenCalledWith(ITEMS[1], 1);
  });

  it("type-ahead jumps to a label starting with the typed key", () => {
    render(ITEMS, vi.fn());
    press("b");
    expect(navRef.activeIndex).toBe(2);
  });

  it("onFocus syncs the active index to the focused row", () => {
    render(ITEMS, vi.fn());
    act(() => navRef.getItemProps(2).onFocus());
    expect(navRef.activeIndex).toBe(2);
  });

  describe("keys typed into a text field inside the list (#9720)", () => {
    function selectionSpy(): TreeSelectionResult {
      return {
        selectedIds: new Set<string>(),
        handleItemClick: vi.fn(),
        handleAreaClick: vi.fn(),
        clearSelection: vi.fn(),
        selectSingle: vi.fn(),
        toggleItem: vi.fn(),
        extendTo: vi.fn(),
        selectAll: vi.fn(),
      } as unknown as TreeSelectionResult;
    }

    function pressIn(testId: string, key: string, opts: Partial<KeyboardEventInit> = {}) {
      const target = container.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
      let event!: KeyboardEvent;
      act(() => {
        event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts });
        target.dispatchEvent(event);
      });
      return event;
    }

    const KEYS: [string, Partial<KeyboardEventInit>][] = [
      ["a", { ctrlKey: true }],
      ["a", { metaKey: true }],
      ["Home", {}],
      ["End", {}],
      ["ArrowDown", {}],
      ["ArrowUp", {}],
      ["b", {}],
      ["c", {}],
      ["Enter", {}],
      ["Escape", {}],
    ];

    for (const testId of ["field", "editable"]) {
      it.each(KEYS)(`leaves %s %o in the ${testId} to the field`, (key, opts) => {
        const selection = selectionSpy();
        act(() => {
          root.render(<FieldHarness items={ITEMS} selection={selection} />);
        });
        const field = container.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
        act(() => field.focus());
        const event = pressIn(testId, key, opts);
        expect(document.activeElement).toBe(field);
        expect(event.defaultPrevented).toBe(false);
        expect(navRef.activeIndex).toBe(0);
        expect(selection.selectAll).not.toHaveBeenCalled();
        expect(selection.clearSelection).not.toHaveBeenCalled();
      });
    }

    it("still selects every row with Ctrl+A on a row", () => {
      const selection = selectionSpy();
      act(() => {
        root.render(<FieldHarness items={ITEMS} selection={selection} />);
      });
      pressIn("row-alpha", "a", { ctrlKey: true });
      expect(selection.selectAll).toHaveBeenCalledTimes(1);
    });
  });
});
