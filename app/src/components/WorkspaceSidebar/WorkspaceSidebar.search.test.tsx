/**
 * #8161: the Workspaces sidebar has the one sidebar search. It shows when
 * there is at least one workspace, finds workspaces by name and description,
 * keeps the user's order, keeps the Active mark on a matching row and shows
 * the shared no-results state with Clear search.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { withTooltip } from "@/test/tooltip";
import type { WorkspaceSummary } from "@/types/workspace";
import { useAppStore } from "@/store/appStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

const workspaces: WorkspaceSummary[] = [
  { id: "ws-1", name: "Production", connectionCount: 3, description: "Live servers" },
  { id: "ws-2", name: "Staging", connectionCount: 1 },
  { id: "ws-3", name: "Lab", connectionCount: 2, description: "Production mirror" },
];

let container: HTMLDivElement;
let root: Root;

const el = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const rowIds = () =>
  Array.from(container.querySelectorAll('[data-testid^="workspace-item-"]'))
    .map((row) => row.getAttribute("data-testid")!)
    .filter((id) => /^workspace-item-ws-\d+$/.test(id))
    .map((id) => id.replace("workspace-item-", ""));

function type(value: string) {
  const input = el("workspace-search") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function render(list: WorkspaceSummary[]) {
  useAppStore.setState({ workspaces: list });
  act(() => root.render(withTooltip(<WorkspaceSidebar />)));
}

describe("WorkspaceSidebar — the one sidebar search (#8161)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState({ workspaces: [] });
  });

  it("shows the search under the toolbar when there are workspaces", () => {
    render(workspaces);
    const search = el("workspace-search") as HTMLInputElement;
    expect(search).not.toBeNull();
    expect(search.getAttribute("aria-label")).toBe("Search workspaces");
    const toolbar = container.querySelector(".sidebar-toolbar")!;
    expect(toolbar.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows no search over an empty list", () => {
    render([]);
    expect(el("workspace-search")).toBeNull();
  });

  it("says why and how many matched, as every sidebar search (#8570)", () => {
    render(workspaces);
    type("production");
    expect(el("workspace-search-count")?.textContent).toBe("2 matches");
    // "Production" matched on its name: no second line.
    expect(el("search-hit-workspace-item-ws-1")).toBeNull();
    // "Lab" matched on its description, which shows with its match marked.
    const line = el("search-hit-workspace-item-ws-3");
    expect(line?.textContent).toBe("Production mirror");
    expect(line?.querySelector("mark.search-match")?.textContent).toBe("Production");
  });

  it("finds workspaces by name and description, in the user's order", () => {
    render(workspaces);
    type("production");
    // "Lab" matches on its description; the stored order stays.
    expect(rowIds()).toEqual(["ws-1", "ws-3"]);
    type("stag");
    expect(rowIds()).toEqual(["ws-2"]);
  });

  it("shows the shared no-results state, and Clear search brings the list back", () => {
    render(workspaces);
    type("nothing-like-this");
    expect(rowIds()).toEqual([]);
    const empty = el("workspace-list-no-results")!;
    expect(empty.textContent).toContain("No workspaces match “nothing-like-this”.");
    act(() => el("workspace-clear-search")!.click());
    expect(rowIds()).toEqual(["ws-1", "ws-2", "ws-3"]);
    expect((el("workspace-search") as HTMLInputElement).value).toBe("");
  });

  it("clears with the search field's own Clear search button", () => {
    render(workspaces);
    type("lab");
    expect(rowIds()).toEqual(["ws-3"]);
    const clear = container.querySelector<HTMLButtonElement>(
      '.sidebar-search button[aria-label="Clear search"]'
    )!;
    act(() => clear.click());
    expect(rowIds()).toEqual(["ws-1", "ws-2", "ws-3"]);
  });

  it("keeps arrow keys on the shown rows while searching", () => {
    render(workspaces);
    type("production");
    expect(el("workspace-item-ws-1")!.getAttribute("tabindex")).toBe("0");
    act(() => {
      el("workspace-list")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    });
    expect(document.activeElement).toBe(el("workspace-item-ws-3"));
  });

  it("ArrowDown in the search moves to the first shown row (#8576)", () => {
    render(workspaces);
    type("lab");
    const search = el("workspace-search") as HTMLInputElement;
    search.focus();
    act(() => {
      search.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement).toBe(el("workspace-item-ws-3"));
    expect(el("workspace-item-ws-3")!.getAttribute("tabindex")).toBe("0");
  });
});
