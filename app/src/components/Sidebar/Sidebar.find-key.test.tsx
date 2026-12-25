/**
 * Cmd/Ctrl+F in the sidebar focuses the shown view's search (#8576), and only
 * there: a focused terminal keeps the key for its own find.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { Sidebar } from "./Sidebar";

vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isMac: () => false,
}));

// A view with the shared search markup and a row to press the key on.
vi.mock("./ConnectionList", () => ({
  ConnectionList: () => (
    <div>
      <div className="sidebar-search">
        <input type="search" defaultValue="web" data-testid="search" />
      </div>
      <button type="button" data-testid="row">
        Row
      </button>
    </div>
  ),
}));

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

function pressFind(target: HTMLElement): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "f",
    code: "KeyF",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
  act(() => root.render(<Sidebar />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Sidebar find key (#8576)", () => {
  it("focuses the view's search and selects its text", () => {
    q("row").focus();
    const event = pressFind(q("row"));
    expect(event.defaultPrevented).toBe(true);
    const search = q("search") as HTMLInputElement;
    expect(document.activeElement).toBe(search);
    expect([search.selectionStart, search.selectionEnd]).toEqual([0, 3]);
  });

  it("leaves the key alone outside the sidebar (a terminal keeps its find)", () => {
    const terminal = document.createElement("textarea");
    document.body.appendChild(terminal);
    terminal.focus();
    const event = pressFind(terminal);
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(terminal);
    terminal.remove();
  });

  it("works again after the sidebar is collapsed and shown", () => {
    act(() => useAppStore.setState({ sidebarCollapsed: true }));
    act(() => useAppStore.setState({ sidebarCollapsed: false }));
    q("row").focus();
    pressFind(q("row"));
    expect(document.activeElement).toBe(q("search"));
  });
});
