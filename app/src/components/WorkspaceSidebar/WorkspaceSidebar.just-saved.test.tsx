/**
 * The workspace just saved from its editor shows the one shared just-saved
 * mark (#8029, #7954) on its row, and only for a moment.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { withTooltip } from "@/test/tooltip";
import type { WorkspaceSummary } from "@/types/workspace";
import { useAppStore } from "@/store/appStore";
import { markRowSaved } from "@/store/savedRows";
import { ROW_JUST_SAVED_MS } from "@/components/ui/rowState";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

const workspaces: WorkspaceSummary[] = [
  { id: "ws-1", name: "Alpha", connectionCount: 3 },
  { id: "ws-2", name: "Bravo", connectionCount: 1 },
];

let container: HTMLDivElement;
let root: Root;

const rowOf = (id: string) =>
  container.querySelector<HTMLElement>(`[data-testid="workspace-item-${id}"]`)!;
const marked = (id: string) => rowOf(id).classList.contains("ui-row--just-saved");

describe("WorkspaceSidebar — the just-saved row (#8029)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({ workspaces });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("marks the workspace the editor saved with the shared mark, then unmarks it", () => {
    act(() => root.render(withTooltip(<WorkspaceSidebar />)));
    expect(marked("ws-2")).toBe(false);

    act(() => markRowSaved("workspaces", "ws-2"));
    expect(marked("ws-2")).toBe(true);
    expect(rowOf("ws-2").getAttribute("data-just-saved")).toBe("true");
    expect(rowOf("ws-2").classList.contains("ui-row--selected")).toBe(false);
    expect(marked("ws-1")).toBe(false);

    act(() => vi.advanceTimersByTime(ROW_JUST_SAVED_MS));
    expect(marked("ws-2")).toBe(false);
  });

  it("holds the mark for a new workspace until its row shows", () => {
    act(() => root.render(withTooltip(<WorkspaceSidebar />)));
    act(() => markRowSaved("workspaces", "ws-3"));
    act(() => vi.advanceTimersByTime(ROW_JUST_SAVED_MS));
    act(() =>
      useAppStore.setState({
        workspaces: [...workspaces, { id: "ws-3", name: "Charlie", connectionCount: 0 }],
      })
    );
    expect(marked("ws-3")).toBe(true);
    act(() => vi.advanceTimersByTime(ROW_JUST_SAVED_MS));
    expect(marked("ws-3")).toBe(false);
  });
});
