/**
 * Tabs rename inline (#7929), like every named item (#7908): F2 on the focused
 * tab, double-click or the menu's "Rename" turn the title into the shared
 * inline field. Enter or leaving the field saves, Escape cancels, and an empty
 * name restores the tab's automatic title. No dialog opens.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TabBar } from "./TabBar";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import type { TerminalTab } from "@/types/terminal";

vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  horizontalListSortingStrategy: {},
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

vi.mock("./TerminalRegistry", () => ({
  useTerminalRegistry: () => ({
    clearTerminal: vi.fn(),
    saveTerminalToFile: vi.fn().mockResolvedValue(undefined),
    copyTerminalToClipboard: vi.fn().mockResolvedValue(undefined),
    openTerminalInEditor: vi.fn(),
    focusTerminal: vi.fn(),
  }),
}));

vi.mock("./ColorPickerDialog", () => ({ ColorPickerDialog: () => null }));

const PANEL_ID = "panel-1";

function makeTab(id: string, isActive: boolean, extra: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `Tab ${id}`,
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: {} },
    panelId: PANEL_ID,
    isActive,
    ...extra,
  };
}

let container: HTMLDivElement;
let root: Root;
let renameTabByUser: ReturnType<typeof vi.fn<(tabId: string, name: string) => void>>;

function render(tabs: TerminalTab[]) {
  act(() => {
    root.render(
      <TooltipProvider>
        <TabBar panelId={PANEL_ID} tabs={tabs} />
      </TooltipProvider>
    );
  });
}

const tabEl = (id: string) => container.querySelector(`[data-testid="tab-${id}"]`) as HTMLElement;
const field = (id: string) =>
  container.querySelector<HTMLInputElement>(`[data-testid="tab-rename-input-${id}"]`);

function keydown(el: Element, key: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  renameTabByUser = vi.fn<(tabId: string, name: string) => void>();
  useAppStore.setState({ terminalSpawnErrors: {}, renameTabByUser });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("TabBar — inline tab rename (#7929)", () => {
  it("F2 on the focused tab turns its title into the inline field, no dialog", () => {
    render([makeTab("t1", true), makeTab("t2", false)]);
    tabEl("t1").focus();
    keydown(tabEl("t1"), "F2");
    const input = field("t1");
    expect(input).not.toBeNull();
    expect(input!.value).toBe("Tab t1");
    expect(input!.closest("[data-inline-rename]")).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(field("t2")).toBeNull();
    expect(document.querySelector(".ui-modal")).toBeNull();
    expect(document.body.textContent).not.toContain("Rename tab");
  });

  it("the tab lists F2 in its keys", () => {
    render([makeTab("t1", true)]);
    expect(tabEl("t1").getAttribute("aria-keyshortcuts")).toContain("F2");
  });

  it("double-click starts the inline rename", () => {
    render([makeTab("t1", true)]);
    act(() => {
      tabEl("t1").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(field("t1")).not.toBeNull();
  });

  it("the menu's Rename shows F2 and starts the inline rename once the menu closes", async () => {
    render([makeTab("t1", true)]);
    await act(async () => {
      tabEl("t1").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    const item = document.querySelector<HTMLElement>('[data-testid="tab-context-rename"]');
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("F2");
    await act(async () => {
      item!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    // The field opens once the menu has finished closing.
    await vi.waitFor(() => expect(field("t1")).not.toBeNull());
    expect(document.querySelector('[data-testid="tab-context-rename"]')).toBeNull();
  });

  it("Enter saves the typed name and puts focus back on the tab", () => {
    render([makeTab("t1", true)]);
    tabEl("t1").focus();
    keydown(tabEl("t1"), "F2");
    type(field("t1")!, "  build box ");
    keydown(field("t1")!, "Enter");
    expect(renameTabByUser).toHaveBeenCalledWith("t1", "build box");
    expect(field("t1")).toBeNull();
    expect(document.activeElement).toBe(tabEl("t1"));
  });

  it("Escape cancels without renaming", () => {
    render([makeTab("t1", true)]);
    tabEl("t1").focus();
    keydown(tabEl("t1"), "F2");
    type(field("t1")!, "other");
    keydown(field("t1")!, "Escape");
    expect(renameTabByUser).not.toHaveBeenCalled();
    expect(field("t1")).toBeNull();
    expect(document.activeElement).toBe(tabEl("t1"));
  });

  it("leaving the field saves a changed name", () => {
    render([makeTab("t1", true)]);
    tabEl("t1").focus();
    keydown(tabEl("t1"), "F2");
    type(field("t1")!, "logs");
    act(() => field("t1")!.blur());
    expect(renameTabByUser).toHaveBeenCalledWith("t1", "logs");
    expect(field("t1")).toBeNull();
  });

  it("an empty name restores the automatic title", () => {
    render([makeTab("t1", true, { title: "mine", autoTitle: "web-01" })]);
    tabEl("t1").focus();
    keydown(tabEl("t1"), "F2");
    expect(field("t1")!.placeholder).toBe("web-01");
    type(field("t1")!, "   ");
    keydown(field("t1")!, "Enter");
    expect(renameTabByUser).toHaveBeenCalledWith("t1", "web-01");
  });

  it("an empty name on a tab with its automatic title changes nothing", () => {
    render([makeTab("t1", true)]);
    tabEl("t1").focus();
    keydown(tabEl("t1"), "F2");
    type(field("t1")!, "");
    keydown(field("t1")!, "Enter");
    expect(renameTabByUser).not.toHaveBeenCalled();
    expect(field("t1")).toBeNull();
  });

  it("keys typed in the field do not reach the tab strip", () => {
    const setActiveTab = vi.fn();
    useAppStore.setState({ setActiveTab });
    render([makeTab("t1", true), makeTab("t2", false)]);
    tabEl("t1").focus();
    keydown(tabEl("t1"), "F2");
    keydown(field("t1")!, "ArrowRight");
    keydown(field("t1")!, " ");
    keydown(field("t1")!, "Delete");
    expect(field("t1")).not.toBeNull();
    expect(setActiveTab).not.toHaveBeenCalled();
  });
});
