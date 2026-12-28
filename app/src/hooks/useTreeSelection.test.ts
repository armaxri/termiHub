import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { useTreeSelection, TreeSelectionResult } from "./useTreeSelection";

function makeEvent(opts: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {}) {
  return {
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...opts,
  } as React.MouseEvent;
}

const FLAT = ["a", "b", "c", "d", "e"];

function SelectionHarness({
  flatIds,
  onResult,
}: {
  flatIds: string[];
  onResult: (r: TreeSelectionResult) => void;
}) {
  const result = useTreeSelection(flatIds);
  onResult(result);
  return null;
}

function DynamicHarness({
  onResult,
}: {
  onResult: (r: TreeSelectionResult, setFlat: (ids: string[]) => void) => void;
}) {
  const [flatIds, setFlatIds] = useState<string[]>(FLAT);
  const result = useTreeSelection(flatIds);
  onResult(result, setFlatIds);
  return null;
}

describe("useTreeSelection", () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: TreeSelectionResult;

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

  it("selects a single item on plain click", () => {
    act(() => {
      root.render(
        createElement(SelectionHarness, { flatIds: FLAT, onResult: (r) => (latest = r) })
      );
    });
    act(() => latest.handleItemClick("b", makeEvent()));
    expect([...latest.selectedIds]).toEqual(["b"]);
  });

  it("toggles item on Ctrl+Click", () => {
    act(() => {
      root.render(
        createElement(SelectionHarness, { flatIds: FLAT, onResult: (r) => (latest = r) })
      );
    });
    act(() => latest.handleItemClick("b", makeEvent({ ctrlKey: true })));
    act(() => latest.handleItemClick("c", makeEvent({ ctrlKey: true })));
    expect(latest.selectedIds.has("b")).toBe(true);
    expect(latest.selectedIds.has("c")).toBe(true);

    act(() => latest.handleItemClick("b", makeEvent({ ctrlKey: true })));
    expect(latest.selectedIds.has("b")).toBe(false);
    expect(latest.selectedIds.has("c")).toBe(true);
  });

  it("selects a range on Shift+Click", () => {
    act(() => {
      root.render(
        createElement(SelectionHarness, { flatIds: FLAT, onResult: (r) => (latest = r) })
      );
    });
    act(() => latest.handleItemClick("b", makeEvent()));
    act(() => latest.handleItemClick("d", makeEvent({ shiftKey: true })));
    expect([...latest.selectedIds].sort()).toEqual(["b", "c", "d"]);
  });

  it("selects a reverse range on Shift+Click", () => {
    act(() => {
      root.render(
        createElement(SelectionHarness, { flatIds: FLAT, onResult: (r) => (latest = r) })
      );
    });
    act(() => latest.handleItemClick("d", makeEvent()));
    act(() => latest.handleItemClick("b", makeEvent({ shiftKey: true })));
    expect([...latest.selectedIds].sort()).toEqual(["b", "c", "d"]);
  });

  it("clears selection via clearSelection()", () => {
    act(() => {
      root.render(
        createElement(SelectionHarness, { flatIds: FLAT, onResult: (r) => (latest = r) })
      );
    });
    act(() => latest.handleItemClick("b", makeEvent()));
    act(() => latest.clearSelection());
    expect(latest.selectedIds.size).toBe(0);
  });

  it("keeps the selection on an Escape outside the list (#9721)", () => {
    act(() => {
      root.render(
        createElement(SelectionHarness, { flatIds: FLAT, onResult: (r) => (latest = r) })
      );
    });
    act(() => latest.handleItemClick("b", makeEvent()));
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    // The list's row key handler clears on Escape; the hook never does.
    expect([...latest.selectedIds]).toEqual(["b"]);
  });

  it("clears selection when clicking empty area", () => {
    act(() => {
      root.render(
        createElement(SelectionHarness, { flatIds: FLAT, onResult: (r) => (latest = r) })
      );
    });
    act(() => latest.handleItemClick("b", makeEvent()));
    const div = document.createElement("div");
    act(() =>
      latest.handleAreaClick({ target: div, currentTarget: div } as unknown as React.MouseEvent)
    );
    expect(latest.selectedIds.size).toBe(0);
  });

  it("does not clear selection when clicking a connection-tree__item", () => {
    act(() => {
      root.render(
        createElement(SelectionHarness, { flatIds: FLAT, onResult: (r) => (latest = r) })
      );
    });
    act(() => latest.handleItemClick("b", makeEvent()));
    const btn = document.createElement("button");
    btn.className = "connection-tree__item";
    document.body.appendChild(btn);
    act(() =>
      latest.handleAreaClick({ target: btn, currentTarget: btn } as unknown as React.MouseEvent)
    );
    expect(latest.selectedIds.size).toBe(1);
    document.body.removeChild(btn);
  });

  it("adds no document keydown listener (#9721)", () => {
    const addSpy = vi.spyOn(document, "addEventListener");
    act(() => {
      root.render(
        createElement(SelectionHarness, { flatIds: FLAT, onResult: (r) => (latest = r) })
      );
    });
    expect(addSpy).not.toHaveBeenCalledWith("keydown", expect.any(Function));
    addSpy.mockRestore();
  });

  it("ignores a click from a menu or dialog portaled out of the tree (#9721)", () => {
    act(() => {
      root.render(
        createElement(SelectionHarness, { flatIds: FLAT, onResult: (r) => (latest = r) })
      );
    });
    act(() => latest.handleItemClick("b", makeEvent()));
    const tree = document.createElement("div");
    const portaled = document.createElement("div");
    act(() =>
      latest.handleAreaClick({
        target: portaled,
        currentTarget: tree,
      } as unknown as React.MouseEvent)
    );
    expect([...latest.selectedIds]).toEqual(["b"]);
  });

  it("uses new anchor for next Shift+Click after plain click", () => {
    act(() => {
      root.render(
        createElement(SelectionHarness, { flatIds: FLAT, onResult: (r) => (latest = r) })
      );
    });
    act(() => latest.handleItemClick("a", makeEvent()));
    act(() => latest.handleItemClick("c", makeEvent({ shiftKey: true })));
    act(() => latest.handleItemClick("d", makeEvent()));
    act(() => latest.handleItemClick("e", makeEvent({ shiftKey: true })));
    expect([...latest.selectedIds].sort()).toEqual(["d", "e"]);
  });

  it("falls through to single select when Shift+Click with no anchor", () => {
    let setFlat!: (ids: string[]) => void;
    act(() => {
      root.render(
        createElement(DynamicHarness, {
          onResult: (r, s) => {
            latest = r;
            setFlat = s;
          },
        })
      );
    });
    act(() => latest.handleItemClick("c", makeEvent({ shiftKey: true })));
    expect([...latest.selectedIds]).toEqual(["c"]);
    void setFlat; // used to suppress unused var warning
  });
  describe("only visible rows in a multi-selection (#6838)", () => {
    let setFlat!: (ids: string[]) => void;

    function renderDynamic() {
      act(() => {
        root.render(
          createElement(DynamicHarness, {
            onResult: (r, s) => {
              latest = r;
              setFlat = s;
            },
          })
        );
      });
    }

    it("drops rows hidden by a filter, and they stay out when shown again", () => {
      renderDynamic();
      act(() => latest.handleItemClick("a", makeEvent()));
      act(() => latest.handleItemClick("c", makeEvent({ ctrlKey: true })));
      act(() => latest.handleItemClick("e", makeEvent({ ctrlKey: true })));
      expect(latest.selectedIds.size).toBe(3);

      // A filter hides "c" and "e".
      act(() => setFlat(["a", "b", "d"]));
      expect([...latest.selectedIds]).toEqual(["a"]);

      act(() => setFlat(FLAT));
      expect([...latest.selectedIds]).toEqual(["a"]);
    });

    it("hides nothing from a multi-selection in the render the rows leave", () => {
      let seen: string[][] = [];
      function Probe() {
        const [flat, setF] = useState<string[]>(FLAT);
        const r = useTreeSelection(flat);
        latest = r;
        setFlat = setF;
        seen.push([...r.selectedIds].filter((id) => !flat.includes(id)));
        return null;
      }
      act(() => root.render(createElement(Probe)));
      act(() => latest.handleItemClick("b", makeEvent()));
      act(() => latest.handleItemClick("d", makeEvent({ ctrlKey: true })));
      seen = [];
      act(() => setFlat(["a", "b", "c"]));
      // Never a render where a hidden row is still part of the selection.
      expect(seen.every((hidden) => hidden.length === 0)).toBe(true);
      expect([...latest.selectedIds]).toEqual(["b"]);
    });

    it("keeps a single hidden selection (the active tab's row in a collapsed folder)", () => {
      renderDynamic();
      act(() => latest.selectSingle("e"));
      act(() => setFlat(["a", "b"]));
      expect([...latest.selectedIds]).toEqual(["e"]);
    });

    it("a hidden single selection never joins a Ctrl+Click selection", () => {
      renderDynamic();
      act(() => latest.selectSingle("e"));
      act(() => setFlat(["a", "b", "c"]));
      act(() => latest.handleItemClick("b", makeEvent({ ctrlKey: true })));
      expect([...latest.selectedIds]).toEqual(["b"]);
    });
  });

  describe("keyboard selection (#6838)", () => {
    beforeEach(() => {
      act(() => {
        root.render(
          createElement(SelectionHarness, { flatIds: FLAT, onResult: (r) => (latest = r) })
        );
      });
    });

    it("toggleItem adds and removes one row", () => {
      act(() => latest.selectSingle("a"));
      act(() => latest.toggleItem("c"));
      expect([...latest.selectedIds].sort()).toEqual(["a", "c"]);
      act(() => latest.toggleItem("a"));
      expect([...latest.selectedIds]).toEqual(["c"]);
    });

    it("extendTo grows a range from the anchor", () => {
      act(() => latest.selectSingle("b"));
      act(() => latest.extendTo("c"));
      act(() => latest.extendTo("d"));
      expect([...latest.selectedIds].sort()).toEqual(["b", "c", "d"]);
      // Back up past the anchor: the range flips.
      act(() => latest.extendTo("a"));
      expect([...latest.selectedIds].sort()).toEqual(["a", "b"]);
    });

    it("extendTo without an anchor starts from the row focus left", () => {
      act(() => latest.extendTo("c", "b"));
      expect([...latest.selectedIds].sort()).toEqual(["b", "c"]);
      act(() => latest.extendTo("d"));
      expect([...latest.selectedIds].sort()).toEqual(["b", "c", "d"]);
    });

    it("extendTo with no anchor at all selects the row alone", () => {
      act(() => latest.extendTo("c"));
      expect([...latest.selectedIds]).toEqual(["c"]);
    });

    it("selectAll selects every visible row", () => {
      act(() => latest.selectAll());
      expect([...latest.selectedIds]).toEqual(FLAT);
    });

    it("selectMany selects exactly the given visible rows (#6841)", () => {
      act(() => latest.selectSingle("a"));
      act(() => latest.selectMany(["b", "hidden", "d"]));
      expect([...latest.selectedIds].sort()).toEqual(["b", "d"]);
      // The last given row is the anchor for a following Shift range.
      act(() => latest.extendTo("c"));
      expect([...latest.selectedIds].sort()).toEqual(["c", "d"]);
    });
  });
});
