import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { SidebarSearch } from "./SidebarSearch";

/** The one key contract of the sidebar search (#8576). */

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

const field = () => container.querySelector<HTMLInputElement>('[data-testid="search"]')!;

function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    field().dispatchEvent(event);
  });
  return event;
}

interface ViewProps {
  initial?: string;
  onTopHit?: () => void;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  children?: React.ReactNode;
}

/** A view: the search, then its list, as every sidebar view lays them out. */
function View({ initial = "", onTopHit, onKeyDown, children }: ViewProps) {
  const [value, setValue] = useState(initial);
  return (
    <div>
      <SidebarSearch
        things="things"
        hasItems
        value={value}
        onValueChange={setValue}
        onActivateTopHit={onTopHit}
        onKeyDown={onKeyDown}
        data-testid="search"
      />
      {children}
    </div>
  );
}

describe("SidebarSearch keys (#8576)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("Enter opens the top hit through the view's callback", () => {
    const onTopHit = vi.fn();
    render(<View initial="web" onTopHit={onTopHit} />);
    const event = press("Enter");
    expect(onTopHit).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("Enter does nothing while an IME composes, or with a modifier", () => {
    const onTopHit = vi.fn();
    render(<View initial="web" onTopHit={onTopHit} />);
    press("Enter", { isComposing: true });
    press("Enter", { shiftKey: true });
    expect(onTopHit).not.toHaveBeenCalled();
  });

  it("ArrowDown moves to the first shown result, skipping hidden ones", () => {
    render(
      <View initial="web">
        <div role="tree" aria-label="List">
          <div style={{ display: "none" }}>
            <div role="treeitem" tabIndex={-1} aria-selected={false} data-testid="hidden-row">
              hidden
            </div>
          </div>
          <div role="treeitem" tabIndex={-1} aria-selected={false} data-testid="row-1">
            one
          </div>
          <div role="treeitem" tabIndex={-1} aria-selected={false} data-testid="row-2">
            two
          </div>
        </div>
      </View>
    );
    field().focus();
    const event = press("ArrowDown");
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement?.getAttribute("data-testid")).toBe("row-1");
  });

  it("ArrowDown also lands on a plain row marked as a result", () => {
    render(
      <View>
        <button type="button" data-sidebar-result data-testid="launcher">
          Ping
        </button>
      </View>
    );
    field().focus();
    press("ArrowDown");
    expect(document.activeElement?.getAttribute("data-testid")).toBe("launcher");
  });

  it("ArrowDown with no result leaves focus and the key alone", () => {
    render(<View initial="zz" />);
    field().focus();
    const event = press("ArrowDown");
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(field());
  });

  it("Escape clears the search, and on an empty field leaves it", () => {
    render(<View initial="web" />);
    field().focus();
    const first = press("Escape");
    expect(first.defaultPrevented).toBe(true);
    expect(field().value).toBe("");
    expect(document.activeElement).toBe(field());
    press("Escape");
    expect(document.activeElement).not.toBe(field());
  });

  it("a view's own key handler runs first and can keep a shared key out", () => {
    const onTopHit = vi.fn();
    render(<View initial="web" onTopHit={onTopHit} onKeyDown={(e) => e.preventDefault()} />);
    press("Enter");
    expect(onTopHit).not.toHaveBeenCalled();
  });

  it("announces its keys", () => {
    render(<View />);
    expect(field().getAttribute("aria-keyshortcuts")).toBe(
      "Enter ArrowDown Escape Control+F Meta+F"
    );
  });
});

const SRC = resolve(__dirname, "..", "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name) ? [path] : [];
  });
}

describe("every sidebar view wires Enter (#8576)", () => {
  it("passes onActivateTopHit to each SidebarSearch it renders", () => {
    const missing: string[] = [];
    let found = 0;
    for (const path of sourceFiles(join(SRC, "components"))) {
      const text = readFileSync(path, "utf8");
      for (const m of text.matchAll(/<SidebarSearch\b[\s\S]*?\/>/g)) {
        found++;
        if (!m[0].includes("onActivateTopHit=")) missing.push(path);
      }
    }
    expect(found).toBeGreaterThanOrEqual(7);
    expect(missing).toEqual([]);
  });
});
