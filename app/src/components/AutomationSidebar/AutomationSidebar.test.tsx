/**
 * The Automations sidebar (#5818, slice 6): one list for what were macros and
 * workflows, with every action the two old sidebars had.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { offReasonOf } from "@/test/offReason";
import { checkA11y } from "@/test/axe";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import { openAutomationRowMenu, openMenu } from "@/test/automationRowMenu";
import { expectOneRowMenu, keyDown, pressOnRow, renameField, typeIn } from "@/test/rowMenuContract";
import { seedLayoutState } from "@/test/layoutState";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationRun } from "@/types/generated/AutomationRun";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve([])) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

const toastSuccess = vi.fn();
const toastError = vi.fn();
const toastInfo = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      success: (...args: unknown[]) => toastSuccess(...args),
      info: (...args: unknown[]) => toastInfo(...args),
      error: (...args: unknown[]) => toastError(...args),
      failure: (f: ToastFailure) => failureTo(toastError, f),
    },
  };
});

import { useAppStore } from "@/store/appStore";
import { flushPendingDeletes } from "@/utils/undoableDelete";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import { setWorkflowRunViewForTest } from "@/store/workflowRunBridge";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { resetRememberedRunTargetChoice } from "@/components/Automations/runTargetChoice";
import { ROW_JUST_SAVED_MS } from "@/components/ui/rowState";
import { AutomationEditorHost, useAutomationEditor } from "@/components/AutomationEditor";
import { AutomationSidebar } from "./AutomationSidebar";
import { automationSectionOpen, useAutomationSections } from "./automationSections";
import { IMPORT_AUTOMATIONS_ANCHOR } from "@/components/Settings/settingsAnchors";

setupConnectionsRegion();

/** The sidebar and the app-level editor it opens. */
const SidebarAndEditor = () => (
  <>
    <AutomationSidebar />
    <AutomationEditorHost />
  </>
);

let container: HTMLDivElement;
let root: Root;
let ro: ResizeObserverMock;

const query = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const click = (testId: string) =>
  act(() => {
    const el = query(testId);
    if (!el) throw new Error(`no ${testId}`);
    el.click();
  });

/** In the open editor, add a "Type keys" step from the "Add step" menu. */
function newTypeKeysStep(): void {
  openMenu("automation-editor-add-step");
  click("automation-editor-add-step-type-keys");
}

function key(el: Element, keyName: string, mods: KeyboardEventInit = {}): void {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: keyName, bubbles: true, ...mods }));
  });
}

/** Choose an entry of an automation's "…" menu. */
function choose(automationId: string, entry: string): void {
  openAutomationRowMenu(automationId);
  click(`automation-menu-${entry}-${automationId}`);
}

function setSearch(value: string): void {
  const input = query("automation-search") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const base = { tags: [] as string[], triggers: [], createdAt: "", updatedAt: "" };
const typed: Automation = {
  ...base,
  id: "macro-1",
  name: "Sudo login",
  description: "Type the login",
  tags: ["ops"],
  steps: [
    {
      kind: "type-keys",
      chunks: [{ data: "sudo -v\r", delayMs: 0 }],
      timing: "recorded",
      recorded: true,
    },
  ],
};
const steps: Automation = {
  ...base,
  id: "workflow-1",
  name: "Deploy prep",
  tags: ["release"],
  steps: [{ kind: "send-command", command: "make build" }],
};
const triggered: Automation = {
  ...base,
  id: "workflow-2",
  name: "Answer on match",
  steps: [{ kind: "wait", delayMs: 100 }],
  triggers: [{ kind: "on-output-match", connectionIds: ["conn-1"], pattern: "yes/no" }],
};
const library = [typed, steps, triggered];

function setLibrary(automations: Automation[]): void {
  useAppStore.setState(automationLibraryState(automations));
}

const storeFns = {
  runAutomation: vi.fn(),
  playMacro: vi.fn(),
  runWorkflow: vi.fn(),
  duplicateAutomation: vi.fn(),
  deleteAutomationFromBackend: vi.fn(),
  saveAutomationToBackend: vi.fn(),
  setWorkflowTriggersEnabled: vi.fn(),
  openSettingsTab: vi.fn(),
  cancelWorkflowRun: vi.fn(),
  cancelMacroPlayback: vi.fn(),
  cancelMacroPlaybackOnTab: vi.fn(),
  openScheduleEditor: vi.fn(),
  toggleRecording: vi.fn(),
  loadAutomationRuns: vi.fn(),
};

function seedTerminals(active: string | null = "tab-a"): void {
  const tab = (id: string, title: string): TerminalTab => ({
    id,
    sessionId: `sess-${id}`,
    title,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "leaf-1",
    isActive: id === active,
  });
  const leaf: LeafPanel = {
    type: "leaf",
    id: "leaf-1",
    tabs: active ? [tab("tab-a", "web-1"), tab("tab-b", "web-2")] : [],
    activeTabId: active,
  };
  seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
}

function failedRun(automationId: string): AutomationRun {
  return {
    id: "r-failed",
    automationId,
    automationName: "x",
    startedAt: "2026-11-24T10:00:00Z",
    endedAt: "2026-11-24T10:00:01Z",
    status: "failed",
    stepsCompleted: 0,
    total: 1,
    origin: "scheduled",
    error: "timed out",
  };
}

beforeEach(() => {
  ro = installResizeObserverMock();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  resetRememberedRunTargetChoice();
  for (const fn of Object.values(storeFns)) fn.mockResolvedValue(undefined);
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ ...storeFns });
  useAutomationSections.setState(useAutomationSections.getInitialState());
  useAutomationEditor.setState({ editing: null });
  seedConnectionsRegion({
    connections: [
      { id: "conn-1", name: "prod", config: { type: "ssh", config: {} }, folderId: null },
    ],
  });
  setWorkflowRunViewForTest({ run: null, output: null });
  seedTerminals();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  ro.restore();
});

async function render(automations: Automation[] = library): Promise<void> {
  setLibrary(automations);
  await act(async () => root.render(withTooltip(<SidebarAndEditor />)));
  await flushAsync();
}

const rowIds = () =>
  Array.from(document.querySelectorAll('[role="treeitem"]')).map((el) =>
    el.getAttribute("data-testid")
  );

describe("one list", () => {
  it("lists typed, step-by-step and triggered automations together, in store order", async () => {
    await render();
    expect(rowIds()).toEqual([
      "automation-item-macro-1",
      "automation-item-workflow-1",
      "automation-item-workflow-2",
    ]);
    // One kind of thing: no row, tooltip or control says macro or workflow.
    expect(query("automation-sidebar")!.textContent).not.toMatch(/macro|workflow/i);
    for (const row of document.querySelectorAll('[role="treeitem"]')) {
      expect(row.getAttribute("aria-description") ?? "").not.toMatch(/macro|workflow/i);
    }
  });

  it("selects no row until the user picks one; the first row is the Tab stop (#8143, #10009, #10021)", async () => {
    await render();
    const first = query("automation-item-macro-1")!;
    expect(first.tabIndex).toBe(0);
    expect(document.querySelectorAll(".ui-row--selected, [aria-selected=true]")).toHaveLength(0);
    // Focus alone selects nothing (#10009), and neither do the arrow keys,
    // as in Connections (#10021): Ctrl/Cmd+Space, Shift+Arrow and a press do.
    act(() => first.focus());
    expect(first.getAttribute("aria-selected")).toBe("false");
    act(() => {
      first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(document.activeElement).not.toBe(first);
    expect(document.activeElement!.getAttribute("aria-selected")).toBe("false");
    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", ctrlKey: true, bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement!.getAttribute("aria-selected")).toBe("true");
  });

  it("shows the name on a row; the description and settings are its tooltip (#8097)", async () => {
    await render();
    expect(query("automation-item-macro-1")!.textContent).toBe("Sudo login");
    expect(query("automation-item-workflow-1")!.textContent).toBe("Deploy prep");
    expect(query("automation-item-workflow-2")!.textContent).toBe("Answer on match");
    expect(query("automation-item-macro-1")!.getAttribute("aria-description")!).toContain(
      "Type the login"
    );
    expect(query("automation-item-workflow-2")!.getAttribute("aria-description")!).toContain(
      "Triggers on"
    );
  });

  it.each([
    ["name", "deploy", ["automation-item-workflow-1"]],
    ["description", "the login", ["automation-item-macro-1"]],
    ["tag", "release", ["automation-item-workflow-1"]],
  ])("searches by %s", async (_field, text, expected) => {
    await render();
    setSearch(text);
    expect(rowIds()).toEqual(expected);
  });

  it("offers to clear a search that finds nothing", async () => {
    await render();
    setSearch("zzz");
    expect(query("automation-no-results")!.textContent).toContain("No automations match “zzz”.");
    click("automation-clear-search-btn");
    expect(rowIds()).toHaveLength(3);
  });
});

describe("empty state", () => {
  it("says what automations are and offers the two ways to make one", async () => {
    await render([]);
    expect(query("automation-empty")!.textContent).toContain("No automations yet");
    click("automation-empty-record-btn");
    expect(storeFns.toggleRecording).toHaveBeenCalledTimes(1);
    // The same entry as New ▾ ▸ Automation…, named the same way (#8297).
    expect(query("automation-empty-new-btn")!.textContent).toBe("New automation");
    click("automation-empty-new-btn");
    expect(query("automation-editor-no-steps")).not.toBeNull();
  });

  it("leaves the one primary to the card: the Schedules group's first step is secondary (#9989)", async () => {
    await render([]);
    click("schedules-section-toggle");
    expect(query("automation-empty-record-btn")!.classList).toContain("ui-btn--primary");
    expect(query("schedules-empty-new-btn")!.classList).toContain("ui-btn--secondary");
    expect(document.querySelectorAll(".ui-btn--primary")).toHaveLength(1);
  });

  it("gives the Schedules group its primary back once an automation exists (#9989)", async () => {
    await render();
    click("schedules-section-toggle");
    expect(query("schedules-empty-new-btn")!.classList).toContain("ui-btn--primary");
  });

  it("without a terminal offers to open one and record there", async () => {
    const recordInNewTerminal = vi.fn(async () => true);
    seedLayoutState({
      rootPanel: { type: "leaf", id: "leaf", tabs: [], activeTabId: null },
      activePanelId: "leaf",
    });
    await render([]);
    act(() => useAppStore.setState({ recordInNewTerminal }));
    expect(query("automation-empty-record-btn")!.textContent).toBe("Open a terminal and record");
    click("automation-empty-record-btn");
    expect(recordInNewTerminal).toHaveBeenCalledTimes(1);
    expect(storeFns.toggleRecording).not.toHaveBeenCalled();
  });

  it("keeps the way to import reachable", async () => {
    await render([]);
    openMenu("automation-toolbar-overflow");
    expect(query("automation-files-btn")!.hasAttribute("data-disabled")).toBe(false);
  });
});

describe("toolbar", () => {
  it("names every action in text", async () => {
    await render();
    expect(query("automation-new-btn")!.textContent).toBe("New");
    expect(query("automation-record-btn")!.textContent).toBe("Record");
    openMenu("automation-toolbar-overflow");
    expect(query("automation-files-btn")!.textContent).toBe("Import or export…");
  });

  it("keeps New ▾ for new things only (#8178)", async () => {
    await render();
    openMenu("automation-new-btn");
    expect(query("automation-new-automation")).not.toBeNull();
    expect(query("automation-files-btn")).toBeNull();
  });

  it("asks for no kind up front: one automation entry and a folder (#8297)", async () => {
    await render();
    openMenu("automation-new-btn");
    const items = Array.from(document.querySelectorAll("[role=menuitem]")).map(
      (el) => el.textContent
    );
    expect(items).toEqual(["Automation…", "Folder"]);
    expect(query("automation-new-steps")).toBeNull();
    expect(query("automation-new-keys")).toBeNull();
  });

  it("opens the one editor with no steps, which offers typed keys as a step", async () => {
    await render();
    openMenu("automation-new-btn");
    click("automation-new-automation");
    expect(query("automation-editor-no-steps")).not.toBeNull();
    newTypeKeysStep();
    expect(query("automation-editor-keys-text-0-0")).not.toBeNull();
  });

  it("records, and says so while it does", async () => {
    await render();
    click("automation-record-btn");
    expect(storeFns.toggleRecording).toHaveBeenCalledTimes(1);
    act(() =>
      useAppStore.setState({
        recording: {
          tabId: "tab-a",
          tabTitle: "web-1",
          keys: 0,
          atPrompt: false,
          judging: 0,
          stopping: false,
          intoEditor: null,
        },
      })
    );
    expect(query("automation-record-btn")!.textContent).toBe("Stop recording");
  });

  it("leaves the stop of a recording for the editor to the bar", async () => {
    await render();
    act(() =>
      useAppStore.setState({
        recording: {
          tabId: "tab-a",
          tabTitle: "web-1",
          keys: 0,
          atPrompt: false,
          judging: 0,
          stopping: false,
          intoEditor: "Deploy",
        },
      })
    );
    expect(query("automation-record-btn")).toBeNull();
  });

  it("folds Record into one menu only below the smallest sidebar", async () => {
    await render();
    ro.resize(184); // the 200px minimum sidebar's toolbar
    expect(query("automation-new-btn")!.textContent).toBe("New");
    expect(query("automation-record-btn")!.textContent).toBe("Record");
    ro.resize(110);
    expect(query("automation-new-btn")).not.toBeNull();
    openMenu("automation-toolbar-overflow");
    expect(query("automation-record-btn")!.getAttribute("role")).toBe("menuitem");
  });
});

describe("running", () => {
  it("runs on the active terminal and says which one", async () => {
    await render();
    for (const id of ["macro-1", "workflow-1"]) {
      click(`automation-start-${id}`);
      expect(storeFns.runAutomation).toHaveBeenLastCalledWith(id);
    }
    expect(query("automation-start-workflow-1")!.getAttribute("aria-label")).toBe(
      "Run Deploy prep"
    );
  });

  it("asks where instead of failing when no terminal is active", async () => {
    seedTerminals(null);
    await render();
    click("automation-start-macro-1");
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
    expect(query("run-targets-dialog")!.textContent).toContain("Run “Sudo login”");
    expect(query("automation-start-macro-1")!.getAttribute("aria-label")).toBe(
      "Run Sudo login on…"
    );
  });

  it.each(["macro-1", "workflow-1"])("runs %s on picked terminals", async (id) => {
    await render();
    choose(id, "run-on");
    click("run-targets-target-pick");
    click("run-targets-terminal-tab-b");
    click("run-targets-run");
    expect(storeFns.runAutomation).not.toHaveBeenCalled(); // asks to confirm
    click("run-targets-run");
    expect(storeFns.runAutomation).toHaveBeenCalledWith(id, {
      targetTabIds: ["tab-a", "tab-b"],
      parallel: true,
    });
  });

  it("edits on a row double-click and never runs, and leaves its buttons alone", async () => {
    await render();
    const dbl = (testId: string) =>
      act(() => {
        query(testId)!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
    dbl("automation-start-macro-1");
    expect(query("automation-editor-dialog")).toBeNull();
    dbl("automation-name-macro-1");
    expect(query("automation-editor-dialog")).not.toBeNull();
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
  });

  it("shows Running and Stop for a step run, and stops every queued terminal with it", async () => {
    setWorkflowRunViewForTest({
      run: {
        runId: "r1",
        workflowId: "workflow-1",
        workflowName: "Deploy prep",
        tabId: "tab-a",
        total: 1,
        completed: 0,
      },
      output: null,
    });
    await render();
    // One mark, its words its name (#8097).
    expect(query("automation-running-workflow-1")!.getAttribute("aria-label")).toBe("Running");
    expect(query("automation-start-workflow-1")).toBeNull();
    // Where and which step: the row's tooltip and its menu.
    expect(query("automation-item-workflow-1")!.getAttribute("aria-description")!).toContain(
      "in web-1, step 1 of 1"
    );
    openAutomationRowMenu("workflow-1");
    expect(query("automation-target-show-r1")!.textContent).toBe("Show web-1 (step 1 of 1)");
    // One terminal: no per-terminal Stop, the row's Stop ends it.
    expect(query("automation-target-stop-r1")).toBeNull();
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    click("automation-stop-workflow-1");
    expect(storeFns.cancelWorkflowRun).toHaveBeenCalledWith();
    // The keyboard never starts it a second time.
    key(query("automation-item-workflow-1")!, "ArrowDown");
    key(query("automation-item-workflow-1")!, "Enter", { ctrlKey: true });
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
  });

  it("lists each terminal of a fan-out with its own stop in the row menu (#3418, #8097)", async () => {
    const target = (runId: string, label: string, completed: number) => ({
      runId,
      workflowId: "workflow-1",
      workflowName: "Deploy prep",
      tabId: `tab-${runId}`,
      label,
      total: 3,
      completed,
    });
    setWorkflowRunViewForTest({
      run: target("r2", "db-2", 2),
      runs: [target("r1", "web-1", 1), target("r2", "db-2", 2)],
      output: null,
    });
    await render();
    expect(query("automation-running-workflow-1")!.getAttribute("aria-label")).toBe("Running 2");
    // The row's Stop ends both, and says so.
    expect(query("automation-stop-workflow-1")!.getAttribute("aria-label")).toBe(
      "Stop Deploy prep on every terminal"
    );
    openAutomationRowMenu("workflow-1");
    expect(query("automation-target-show-r1")!.textContent).toBe("Show web-1 (step 2 of 3)");
    expect(query("automation-target-show-r2")!.textContent).toBe("Show db-2 (step 3 of 3)");
    click("automation-target-stop-r2");
    expect(storeFns.cancelWorkflowRun).toHaveBeenLastCalledWith("r2");
    click("automation-stop-workflow-1");
    expect(storeFns.cancelWorkflowRun).toHaveBeenLastCalledWith();
  });

  it("shows a keystroke playback the same way, one terminal or several", async () => {
    await render();
    const playback = {
      macroId: "macro-1",
      macroName: "Sudo login",
      tabId: "tab-a",
      total: 4,
      played: 2,
    };
    act(() => useAppStore.setState({ macroPlayback: playback }));
    expect(query("automation-running-macro-1")!.getAttribute("aria-label")).toBe("Running");
    click("automation-stop-macro-1");
    expect(storeFns.cancelMacroPlayback).toHaveBeenCalledTimes(1);
    expect(storeFns.cancelWorkflowRun).not.toHaveBeenCalled();

    act(() =>
      useAppStore.setState({
        macroPlayback: {
          ...playback,
          targetTabIds: ["tab-a", "tab-b"],
          targetProgress: { "tab-a": 3, "tab-b": 1 },
        },
      })
    );
    const title = query("automation-item-macro-1")!.getAttribute("aria-description")!;
    expect(title).toContain("in web-1, 75 % typed");
    expect(title).toContain("in web-2, 25 % typed");
    openAutomationRowMenu("macro-1");
    click("automation-target-stop-tab-b");
    expect(storeFns.cancelMacroPlaybackOnTab).toHaveBeenCalledWith("tab-b");
  });
});

describe("a row at rest (#8097)", () => {
  it("is one line: its icon and its name, and nothing else", async () => {
    await render();
    for (const id of ["macro-1", "workflow-1", "workflow-2"]) {
      const item = query(`automation-item-${id}`)!;
      // The Connections tree row, at its density.
      expect(item.classList).toContain("connection-tree__item");
      expect(item.classList).toContain("ui-row--tree");
      // One icon, the name, no second line, no control inside.
      expect(item.querySelectorAll("svg")).toHaveLength(1);
      expect(item.querySelector(".connection-tree__description")).toBeNull();
      expect(item.querySelectorAll("button, input, [role=switch]")).toHaveLength(0);
    }
    expect(query("automation-item-macro-1")!.textContent).toBe("Sudo login");
    expect(query("automation-item-workflow-2")!.textContent).toBe("Answer on match");
  });

  it("keeps its actions to the shared reveal, out of the Tab order", async () => {
    await render();
    const row = query("automation-row-workflow-1")!;
    expect(row.classList).toContain("ui-row-reveal");
    for (const testId of ["automation-start-workflow-1", "automation-more-workflow-1"]) {
      const button = query(testId)!;
      expect(button.classList).toContain("ui-row-actions");
      expect(button.classList).not.toContain("ui-row-actions--pinned");
      expect(button.tabIndex).toBe(-1);
    }
  });

  it("announces the tree row's keys, as a connection row does", async () => {
    await render();
    const keys = query("automation-item-workflow-1")!.getAttribute("aria-keyshortcuts") ?? "";
    expect(keys.split(" ")).toEqual(expect.arrayContaining(["Shift+F10", "F2", "Delete"]));
  });

  it("leads with a bolt only when something starts it by itself", async () => {
    await render([typed, steps, triggered, { ...triggered, id: "off", triggersEnabled: false }]);
    const icon = (id: string) =>
      query(`automation-item-${id}`)!.querySelector("svg")!.getAttribute("data-icon");
    expect(icon("macro-1")).toBe("keys");
    expect(icon("workflow-1")).toBe("steps");
    expect(icon("workflow-2")).toBe("triggers");
    // Its triggers are off: a struck bolt, so it still reads as a trigger (#8110).
    expect(icon("off")).toBe("triggers-off");
  });

  it("says in its tooltip what it no longer shows", async () => {
    await render();
    expect(query("automation-item-macro-1")!.getAttribute("aria-label")).toMatch(/^Sudo login/);
    // Its description with its tags, on one line (#8199).
    expect(
      query("automation-item-macro-1")!.getAttribute("aria-description")!.split("\n")[0]
    ).toMatch(/^Type the login/);
    expect(query("automation-item-workflow-2")!.getAttribute("aria-description")!).toContain(
      "Triggers on · Matching output in prod"
    );
  });
});

describe("markers", () => {
  it("switches triggers from the row menu without running or opening anything", async () => {
    await render();
    expect(query("automation-item-workflow-2")!.getAttribute("data-triggers")).toBe("on");
    choose("workflow-2", "triggers");
    expect(storeFns.setWorkflowTriggersEnabled).toHaveBeenCalledWith("workflow-2", false);
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
    expect(query("automation-editor-dialog")).toBeNull();
  });

  it("says what no longer happens while they are off, and still offers Run", async () => {
    await render([{ ...triggered, triggersEnabled: false }]);
    expect(query("automation-item-workflow-2")!.getAttribute("aria-description")!).toContain(
      "Triggers off · Matching output in prod"
    );
    expect(query("automation-item-workflow-2")!.getAttribute("data-triggers")).toBe("off");
    expect(query("automation-start-workflow-2")).not.toBeNull();
    // At rest, in words (#8110): the row's one mark reads "Off", and says the rest.
    const mark = query("automation-triggers-off-workflow-2")!;
    expect(mark.textContent).toBe("Off");
    expect(mark.getAttribute("aria-label")).toBe(
      "Triggers off · Matching output in prod. They do not start it. You can still run it."
    );
    expect(query("automation-item-workflow-2")!.getAttribute("data-mark")).toBe("triggers-off");
    expect(query("automation-item-workflow-2")!.getAttribute("aria-label")).toContain(
      "Triggers off"
    );
    openAutomationRowMenu("workflow-2");
    expect(query("automation-menu-triggers-workflow-2")!.textContent).toBe("Turn triggers on");
    click("automation-menu-triggers-workflow-2");
    expect(storeFns.setWorkflowTriggersEnabled).toHaveBeenCalledWith("workflow-2", true);
  });

  it("marks no armed trigger, and lets a live state win over Off (#8110)", async () => {
    await render([triggered, { ...steps, triggers: triggered.triggers, triggersEnabled: false }]);
    expect(query("automation-triggers-off-workflow-2")).toBeNull();
    expect(query("automation-item-workflow-2")!.getAttribute("data-mark")).toBeNull();
    act(() => useAppStore.setState({ automationRuns: [failedRun("workflow-1")] }));
    const item = query("automation-item-workflow-1")!;
    expect(item.getAttribute("data-mark")).toBe("failed");
    expect(query("automation-triggers-off-workflow-1")).toBeNull();
    expect(item.getAttribute("aria-label")).toContain("Triggers off");
  });

  it("keeps the switch of an automation with only a hotkey, on and off", async () => {
    const hotkey: Automation = {
      ...triggered,
      triggers: [{ kind: "hotkey", binding: "Ctrl+Alt+D" }],
      triggersEnabled: false,
    };
    await render([hotkey]);
    expect(query("automation-item-workflow-2")!.getAttribute("aria-description")!).toContain(
      "Hotkey Ctrl+Alt+D"
    );
    choose("workflow-2", "triggers");
    expect(storeFns.setWorkflowTriggersEnabled).toHaveBeenCalledWith("workflow-2", true);
    act(() => setLibrary([{ ...hotkey, triggersEnabled: undefined }]));
    expect(query("automation-item-workflow-2")!.getAttribute("aria-description")!).toContain(
      "Triggers on · Hotkey Ctrl+Alt+D"
    );
  });

  it("keeps a mark on a row whose step runs an automation that is not there (files-2)", async () => {
    await render([{ ...steps, steps: [{ kind: "run-automation", automationId: "gone" }] }]);
    const item = query("automation-item-workflow-1")!;
    expect(item.getAttribute("aria-description")).toContain(
      "Step 1 runs an automation that was deleted"
    );
    // The run would stop there, so it cannot run (#6925): "Blocked", no Run.
    expect(query("automation-start-workflow-1")).toBeNull();
    expect(query("automation-blocked-workflow-1")).not.toBeNull();
    key(item, "Enter", { ctrlKey: true });
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
    choose("workflow-1", "edit");
    expect(useAutomationEditor.getState().editing).not.toBeNull();
  });

  it("says a blocked row's deleted automation once (#8587)", async () => {
    // The gallery's "Deploy and check": step 2 runs a deleted automation.
    await render([
      {
        ...steps,
        name: "Deploy and check",
        steps: [
          { kind: "send-command", command: "make deploy" },
          { kind: "run-automation", automationId: "deleted" },
        ],
      },
    ]);
    const description = query("automation-item-workflow-1")!.getAttribute("aria-description")!;
    expect(description).toContain(
      "Blocked · Step 2 runs an automation that was deleted, so the run would stop there. " +
        "Choose another one in the step."
    );
    expect(description.match(/Step 2 /g)).toHaveLength(1);
    expect(description).not.toContain("not in your library");
  });

  it("still runs one whose deleted automation is tolerated, and marks it (#6925)", async () => {
    await render([
      {
        ...steps,
        steps: [{ kind: "run-automation", automationId: "gone", continueOnError: true }],
      },
    ]);
    expect(query("automation-attention-workflow-1")).not.toBeNull();
    // Not held back, so the step is named by its own mark (#8587).
    expect(query("automation-item-workflow-1")!.getAttribute("aria-description")).toContain(
      "Step 1 runs an automation that is not in your library"
    );
    expect(query("automation-start-workflow-1")).not.toBeNull();
    expect(query("automation-blocked-workflow-1")).toBeNull();
  });

  it("says which step cannot run instead of offering Run", async () => {
    await render([
      {
        ...steps,
        steps: [{ kind: "run-local-process", program: "make", args: [] }],
      },
    ]);
    expect(query("automation-start-workflow-1")).toBeNull();
    const item = query("automation-item-workflow-1")!;
    expect(item.getAttribute("aria-description")).toMatch(
      /Blocked · .*Allow experimental features/
    );
    // The one held-back mark of every list (#8200): its word, never a failure's.
    const blocked = query("automation-blocked-workflow-1")!;
    expect(blocked.getAttribute("aria-label")).toMatch(/^Blocked · /);
    expect(blocked.classList).toContain("tree-row-mark--warning");
    expect(blocked.querySelector("svg.lucide-ban")).not.toBeNull();
    // Muted, as a connection that cannot be used now.
    expect(item.classList).toContain("connection-tree__item--unavailable");
    key(item, "Enter", { ctrlKey: true });
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
    expect(item.getAttribute("aria-label")).toContain("Blocked");
  });

  it("lets ArrowDown reach the off Run and Run on… in the row menu, saying why (#9023)", async () => {
    await render([
      {
        ...steps,
        steps: [{ kind: "run-local-process", program: "make", args: [] }],
      },
    ]);
    // Radix moves focus between rows on a timer after the key.
    const arrowDown = async () => {
      act(() => {
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
        );
      });
      await flushAsync();
    };
    openAutomationRowMenu("workflow-1");
    const run = query("automation-menu-run-workflow-1")!;
    const runOn = query("automation-menu-run-on-workflow-1")!;
    // Not skipped by the arrows, as a Radix-disabled row would be. The reason
    // line's step (Open settings) leads the menu (#9304).
    for (let i = 0; i < 4 && document.activeElement !== run; i++) await arrowDown();
    expect(document.activeElement).toBe(run);
    expect(run.getAttribute("aria-disabled")).toBe("true");
    expect(offReasonOf(run)).toMatch(/Allow experimental features/);
    // Arrived by the arrows, jsdom's Radix may take the next key to settle.
    for (let i = 0; i < 12 && document.activeElement !== runOn; i++) await arrowDown();
    expect(document.activeElement).toBe(runOn);
    expect(offReasonOf(runOn)).toMatch(/Allow experimental features/);
    // Selecting an off row does nothing and keeps the menu open.
    key(run, "Enter");
    act(() => run.click());
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
    expect(query("automation-menu-run-workflow-1")).not.toBeNull();
  });

  it("a run that waits for the user says so, and is not Running (#6026)", async () => {
    setWorkflowRunViewForTest({
      run: {
        runId: "r1",
        workflowId: "workflow-1",
        workflowName: "Deploy prep",
        tabId: "tab-a",
        total: 2,
        completed: 1,
      },
      output: null,
    });
    useAppStore.setState({ automationWaits: [{ runId: "r1" }] as never });
    await render();
    const mark = query("automation-running-workflow-1")!;
    expect(mark.getAttribute("aria-label")).toBe("Waiting for you");
    expect(mark.getAttribute("data-waiting")).toBe("true");
    expect(query("automation-item-workflow-1")!.getAttribute("aria-description")!).toContain(
      "step 2 of 2 waits for you"
    );
  });

  it("reports a failed disarm", async () => {
    storeFns.setWorkflowTriggersEnabled.mockRejectedValue(new Error("disk full"));
    await render();
    choose("workflow-2", "triggers");
    await flushAsync();
    expect(toastError).toHaveBeenCalledWith(
      "Couldn't change the triggers of “Answer on match” — disk full"
    );
  });

  it("has no switch without an automatic trigger", async () => {
    await render();
    openAutomationRowMenu("workflow-1");
    expect(query("automation-menu-triggers-workflow-1")).toBeNull();
    expect(query("automation-item-macro-1")!.getAttribute("data-triggers")).toBe("none");
  });

  it("marks a failed automatic run, and its menu leads to its history", async () => {
    await render();
    act(() => useAppStore.setState({ automationRuns: [failedRun("workflow-1")] }));
    expect(query("automation-failed-workflow-1")!.getAttribute("aria-label")).toBe("Failed");
    expect(query("automation-failed-macro-1")).toBeNull();
    choose("workflow-1", "history");
    expect(query("automation-history-list")).not.toBeNull();
    expect(useAutomationSections.getState().historyAutomationId).toBe("workflow-1");
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
  });

  it("shows one mark only, the most urgent (#8097)", async () => {
    await render([
      {
        ...steps,
        importedInPart: ["triggers"],
        steps: [{ kind: "run-local-process", program: "make", args: [] }],
      },
    ]);
    act(() => useAppStore.setState({ automationRuns: [failedRun("workflow-1")] }));
    const item = query("automation-item-workflow-1")!;
    expect(item.querySelectorAll(".automation-item__mark")).toHaveLength(1);
    expect(item.getAttribute("data-mark")).toBe("failed");
    // The others are still said: in the tooltip and the accessible name.
    expect(item.getAttribute("aria-description")).toContain("Blocked");
    expect(item.getAttribute("aria-description")).toContain("Imported in part");
    expect(item.getAttribute("aria-label")).toContain("Blocked");
  });
});

describe("reason line (#9304)", () => {
  const localProgram: Automation = {
    ...steps,
    steps: [{ kind: "run-local-process", program: "make", args: [] }],
  };

  it("says under a blocked row why, with the setting that frees it", async () => {
    await render([localProgram]);
    const line = query("automation-reason-workflow-1")!;
    expect(line.textContent).toContain("Allow experimental features");
    expect(line.getAttribute("data-state")).toBe("warning");
    // The tooltip says the state word only; the line says the rest.
    const title = tooltipOf(query("automation-name-workflow-1"))!;
    expect(title).toContain("Blocked");
    expect(title).not.toContain("Allow experimental features");
    click("automation-reason-step-openSettings-workflow-1");
    expect(storeFns.openSettingsTab).toHaveBeenCalledWith({ category: "general" });
  });

  it("says under a failed row why its last run failed, with Edit and History", async () => {
    await render();
    act(() => useAppStore.setState({ automationRuns: [failedRun("workflow-1")] }));
    const line = query("automation-reason-workflow-1")!;
    expect(line.textContent).toContain("Last run failed. Timed out");
    expect(line.getAttribute("data-state")).toBe("error");
    expect(query("automation-reason-macro-1")).toBeNull();
    expect(tooltipOf(query("automation-name-workflow-1"))).not.toMatch(/timed out/i);
    click("automation-reason-step-history-workflow-1");
    expect(useAutomationSections.getState().historyAutomationId).toBe("workflow-1");
    click("automation-reason-step-edit-workflow-1");
    expect(useAutomationEditor.getState().editing).not.toBeNull();
  });

  it("leads a failed row that running again fixes with Run again…, as its toast", async () => {
    await render();
    act(() =>
      useAppStore.setState({
        automationRuns: [{ ...failedRun("workflow-1"), failure: { kind: "disconnected" } }],
      })
    );
    const steps = query("automation-reason-steps-workflow-1")!;
    expect(Array.from(steps.querySelectorAll("button")).map((b) => b.textContent)).toEqual([
      "Run again…",
      "History",
    ]);
    click("automation-reason-step-again-workflow-1");
    expect(query("run-targets-run")).not.toBeNull();
  });

  it("lists the line's steps first in the row menu", async () => {
    await render();
    act(() => useAppStore.setState({ automationRuns: [failedRun("workflow-1")] }));
    openAutomationRowMenu("workflow-1");
    const items = Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) =>
      el.getAttribute("data-testid")
    );
    expect(items.slice(0, 2)).toEqual([
      "automation-menu-edit-workflow-1",
      "automation-menu-history-workflow-1",
    ]);
    expect(items.filter((id) => id === "automation-menu-edit-workflow-1")).toHaveLength(1);
  });

  it("keeps the line out of the tree: its steps are no Tab stop, its row says it (#9338)", async () => {
    await render([localProgram, typed]);
    const step = query("automation-reason-step-openSettings-workflow-1")!;
    expect(step.tabIndex).toBe(-1);
    const line = query("automation-reason-workflow-1")!;
    expect(line.getAttribute("aria-hidden")).toBe("true");
    const sentence = (line.firstChild?.textContent ?? "").trim();
    expect(sentence).not.toBe("");
    expect(query("automation-item-workflow-1")!.getAttribute("aria-description")).toContain(
      sentence
    );
  });
});

describe("row actions", () => {
  it.each(["macro-1", "workflow-1"])(
    "opens the editor on %s, from a double-click and the menu",
    async (id) => {
      await render();
      act(() => {
        query(`automation-item-${id}`)!.dispatchEvent(
          new MouseEvent("dblclick", { bubbles: true })
        );
      });
      expect(query("automation-editor-dialog")).not.toBeNull();
      click("automation-editor-cancel");
      expect(query("automation-editor-dialog")).toBeNull();
      choose(id, "edit");
      expect(query("automation-editor-dialog")).not.toBeNull();
    }
  );

  it("schedules, shows recent runs, duplicates and runs from the menu", async () => {
    await render();
    choose("macro-1", "schedule");
    expect(storeFns.openScheduleEditor).toHaveBeenCalledWith({
      action: { kind: "automation", automationId: "macro-1" },
    });
    choose("macro-1", "history");
    expect(automationSectionOpen("history")).toBe(true);
    expect(useAutomationSections.getState().historyAutomationId).toBe("macro-1");
    choose("workflow-1", "duplicate");
    expect(storeFns.duplicateAutomation).toHaveBeenCalledWith("workflow-1");
    choose("workflow-1", "run");
    expect(storeFns.runAutomation).toHaveBeenCalledWith("workflow-1");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("reports a failed duplicate", async () => {
    storeFns.duplicateAutomation.mockRejectedValue(new Error("disk full"));
    await render();
    choose("macro-1", "duplicate");
    await flushAsync();
    expect(toastError).toHaveBeenCalledWith("Couldn't duplicate “Sudo login” — disk full");
  });

  it("starts a new automation from typed keystrokes (was: promote a macro)", async () => {
    await render();
    choose("macro-1", "use-in-new");
    expect((query("automation-editor-name") as HTMLInputElement).value).toBe("Sudo login");
    expect(query("automation-editor-step-automation-0")!.textContent).toContain("Sudo login");
    click("automation-editor-cancel");
    openAutomationRowMenu("workflow-1");
    expect(query("automation-menu-use-in-new-workflow-1")).toBeNull();
  });

  it("deletes only after a confirmation, with Undo (#7909)", async () => {
    await render();
    choose("workflow-1", "delete");
    expect(storeFns.deleteAutomationFromBackend).not.toHaveBeenCalled();
    expect(query("confirm-delete-dialog")!.textContent).toContain(
      "Delete automation “Deploy prep”?"
    );
    expect(query("confirm-delete-dialog")!.textContent).toContain("You can undo it right after.");
    expect(query("confirm-delete-dialog")!.textContent).not.toContain("It is used by");
    click("confirm-delete-confirm");
    // The row goes at once; the backend delete waits out the Undo window.
    expect(query("automation-item-workflow-1")).toBeNull();
    expect(toastInfo).toHaveBeenCalledWith(
      "Deleted automation “Deploy prep”",
      expect.objectContaining({ testId: "automation-delete-undo-toast" })
    );
    await act(() => flushPendingDeletes());
    expect(storeFns.deleteAutomationFromBackend).toHaveBeenCalledWith("workflow-1");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("Undo restores a deleted automation and never deletes it (#7909)", async () => {
    await render();
    choose("workflow-1", "delete");
    click("confirm-delete-confirm");
    const [, opts] = toastInfo.mock.calls[0] as [string, { action: { onClick: () => void } }];
    act(() => opts.action.onClick());
    expect(query("automation-item-workflow-1")).not.toBeNull();
    await act(() => flushPendingDeletes());
    expect(storeFns.deleteAutomationFromBackend).not.toHaveBeenCalled();
  });

  it("Cancel keeps the automation", async () => {
    await render();
    choose("workflow-1", "delete");
    click("confirm-delete-cancel");
    expect(query("automation-item-workflow-1")).not.toBeNull();
    await act(() => flushPendingDeletes());
    expect(storeFns.deleteAutomationFromBackend).not.toHaveBeenCalled();
  });

  it("reports a failed delete and shows the automation again", async () => {
    storeFns.deleteAutomationFromBackend.mockRejectedValue(new Error("disk full"));
    await render();
    choose("macro-1", "delete");
    click("confirm-delete-confirm");
    await act(() => flushPendingDeletes());
    await flushAsync();
    expect(toastError).toHaveBeenCalledWith("Couldn't delete automation “Sudo login” — disk full");
    expect(query("automation-item-macro-1")).not.toBeNull();
  });

  it("opens the same menu by right-click, … and Shift+F10, in the shared words (#7908)", async () => {
    await render();
    const entries = expectOneRowMenu(query("automation-item-macro-1")!);
    const hint = /(Enter|Space|F2|Delete|Ctrl\+Shift\+[↑↓]|⌘⇧[↑↓])$/;
    expect(entries.map((e) => e.replace(hint, ""))).toEqual([
      "Run",
      "Run on…",
      "Schedule…",
      "Show in History",
      "---",
      "Edit…",
      "Rename",
      "Duplicate",
      "New automation from this…",
      "Move to folder",
      "Move up",
      "Move down",
      "---",
      "Delete…",
    ]);
  });

  it("renames in place with F2, refusing a name another automation has (#7908)", async () => {
    storeFns.saveAutomationToBackend.mockResolvedValue(undefined);
    await render();
    pressOnRow(query("automation-item-macro-1")!, "F2");
    typeIn(renameField()!, "deploy PREP");
    keyDown(renameField()!, "Enter");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("already exists");
    typeIn(renameField()!, "Sudo login (prod)");
    keyDown(renameField()!, "Enter");
    await flushAsync();
    expect(storeFns.saveAutomationToBackend).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "macro-1", name: "Sudo login (prod)" })
    );
    expect(document.activeElement).toBe(query("automation-item-macro-1"));
  });

  it("deletes with the Delete key through the shared confirmation (#7908)", async () => {
    await render();
    pressOnRow(query("automation-item-workflow-1")!, "Delete");
    await flushAsync();
    expect(query("confirm-delete-dialog")!.textContent).toContain("Deploy prep");
  });
});

describe("the editor", () => {
  const set = (testId: string, value: string) => {
    const input = query(testId) as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("stores an edit and keeps the dialog when that fails", async () => {
    storeFns.saveAutomationToBackend.mockRejectedValueOnce(new Error("disk full"));
    await render();
    choose("macro-1", "edit");
    set("automation-editor-name", "Sudo prompt");
    click("automation-editor-save");
    await flushAsync();
    expect(toastError).toHaveBeenCalledWith("Couldn't save automation — disk full");
    expect(query("automation-editor-dialog")).not.toBeNull();
    click("automation-editor-save");
    await flushAsync();
    expect(query("automation-editor-dialog")).toBeNull();
    expect(storeFns.saveAutomationToBackend).toHaveBeenLastCalledWith({
      ...typed,
      name: "Sudo prompt",
    });
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
  });

  it("stores nothing when nothing changed", async () => {
    await render();
    choose("macro-1", "edit");
    click("automation-editor-save");
    await flushAsync();
    expect(query("automation-editor-dialog")).toBeNull();
    expect(storeFns.saveAutomationToBackend).not.toHaveBeenCalled();
    expect(query("automation-item-macro-1")!.hasAttribute("data-just-saved")).toBe(false);
  });

  it("creates typed keys under a fresh id, and Save and run runs them", async () => {
    await render();
    openMenu("automation-new-btn");
    click("automation-new-automation");
    newTypeKeysStep();
    set("automation-editor-name", "Greet");
    set("automation-editor-keys-text-0-0", "echo hi\\r");
    click("automation-editor-save-run");
    await flushAsync();
    const saved = storeFns.saveAutomationToBackend.mock.calls[0][0] as Automation;
    expect(saved).toMatchObject({
      name: "Greet",
      steps: [
        { kind: "type-keys", chunks: [{ data: "echo hi\r", delayMs: 0 }], timing: "recorded" },
      ],
    });
    expect(saved.id).toMatch(/^automation-/);
    expect(storeFns.runAutomation).toHaveBeenCalledWith(saved.id);
  });

  it("Save and run answers output in the watched terminal, not the active one (#6700)", async () => {
    await render();
    const watched: TerminalTab = {
      id: "tab-w",
      sessionId: "sess-w",
      title: "watched",
      connectionType: "local",
      contentType: "terminal",
      config: { type: "local", config: {} },
      panelId: "leaf-1",
      isActive: false,
      connectionId: "conn-1",
    };
    const active: TerminalTab = { ...watched, id: "tab-a", title: "web-1", isActive: true };
    delete active.connectionId;
    const leaf: LeafPanel = {
      type: "leaf",
      id: "leaf-1",
      tabs: [active, watched],
      activeTabId: "tab-a",
    };
    act(() => seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" }));
    choose("workflow-2", "edit");
    click("automation-editor-save-run");
    await flushAsync();
    expect(storeFns.runAutomation).toHaveBeenCalledWith("workflow-2", { targetTabIds: ["tab-w"] });
  });

  it("Save and run asks where without an active terminal", async () => {
    await render();
    seedTerminals(null);
    await flushAsync();
    choose("workflow-1", "edit");
    click("automation-editor-save-run");
    await flushAsync();
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
    expect(query("run-targets-dialog")).not.toBeNull();
  });

  it("opens the schedule editor for a new automation once it is saved", async () => {
    await render();
    openMenu("automation-new-btn");
    click("automation-new-automation");
    newTypeKeysStep();
    set("automation-editor-name", "Greet");
    set("automation-editor-keys-text-0-0", "x");
    click("automation-editor-when-toggle");
    openMenu("automation-editor-add-trigger");
    click("automation-editor-add-schedule");
    await flushAsync();
    expect(storeFns.openScheduleEditor).not.toHaveBeenCalled();
    click("automation-editor-save");
    await flushAsync();
    const { id } = storeFns.saveAutomationToBackend.mock.calls[0][0] as Automation;
    expect(storeFns.openScheduleEditor).toHaveBeenCalledWith({
      action: { kind: "automation", automationId: id },
    });
  });

  describe("mark the saved row (#5687)", () => {
    afterEach(() => {
      vi.useRealTimers();
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    });

    it.each(["macro-1", "workflow-2"])(
      "highlights %s, scrolls it into view, then unmarks it",
      async (id) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const scrolled: Array<{ testId: string | null; opts: unknown }> = [];
        HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, opts?: unknown) {
          scrolled.push({ testId: this.getAttribute("data-testid"), opts });
        } as HTMLElement["scrollIntoView"];
        await act(async () => {
          setLibrary(library);
          root.render(withTooltip(<SidebarAndEditor />));
        });
        choose(id, "edit");
        set("automation-editor-name", "Renamed");
        scrolled.length = 0;
        click("automation-editor-save");
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        // The mark is on the row's wrapper, as on a connection row (#8097).
        const row = query(`automation-row-${id}`)!;
        expect(row.getAttribute("data-just-saved")).toBe("true");
        expect(row.classList.contains("ui-row--just-saved")).toBe(true);
        expect(scrolled.filter((s) => s.testId === `automation-item-${id}`)).toEqual([
          { testId: `automation-item-${id}`, opts: { block: "nearest", behavior: "smooth" } },
        ]);
        expect(query("automation-row-workflow-1")!.hasAttribute("data-just-saved")).toBe(false);
        act(() => {
          vi.advanceTimersByTime(ROW_JUST_SAVED_MS);
        });
        expect(query(`automation-row-${id}`)!.hasAttribute("data-just-saved")).toBe(false);
        expect(toastSuccess).not.toHaveBeenCalled();
      }
    );
  });
});

describe("files (#5818, slice 11)", () => {
  it("links to the settings, where import and export live", async () => {
    await render();
    openMenu("automation-toolbar-overflow");
    click("automation-files-btn");
    // It lands on the automations section of Import & migration (#6581).
    expect(storeFns.openSettingsTab).toHaveBeenCalledWith({
      category: "import",
      section: IMPORT_AUTOMATIONS_ANCHOR,
    });
  });

  it("has no export of its own on a row: the list moves to a file from Settings (#8201)", async () => {
    await render();
    openAutomationRowMenu("macro-1");
    expect(query("automation-menu-delete-macro-1")).not.toBeNull();
    expect(query("automation-menu-export-macro-1")).toBeNull();
  });
});

describe("sections", () => {
  it("starts with Schedules and History closed, and opens them from their headers", async () => {
    await render();
    for (const [toggle, content] of [
      ["schedules-section-toggle", "schedules-empty"],
      ["automation-history-toggle", "automation-history-empty"],
    ]) {
      expect(query(toggle)!.getAttribute("aria-expanded")).toBe("false");
      expect(query(content)).toBeNull();
      click(toggle);
      const button = query(toggle)!;
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(document.getElementById(button.getAttribute("aria-controls")!)).not.toBeNull();
      expect(query(content)).not.toBeNull();
    }
  });

  it("keeps what is open for the session", async () => {
    await render();
    click("automation-history-toggle");
    act(() => root.unmount());
    root = createRoot(container);
    await render();
    expect(query("automation-history-toggle")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("closes the list to leave its room, and still counts what is in it (#6418)", async () => {
    await render();
    const toggle = () => query("automation-list-toggle")!;
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(toggle().getAttribute("aria-controls")!)).toBe(
      query("automation-list")
    );
    // Open, a plain header as Connections' "Saved" (#8097); closed, it counts.
    expect(query("automation-list-header")!.textContent).not.toContain("(3)");
    click("automation-list-toggle");
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(query("automation-list")).toBeNull();
    // The search stays above the closed list's header (#7904).
    expect(query("automation-search")).not.toBeNull();
    expect(query("automation-list-header")!.textContent).toContain("(3)");
    // Kept for the session, like the sections below it.
    act(() => root.unmount());
    root = createRoot(container);
    await render();
    expect(query("automation-list")).toBeNull();
    click("automation-list-toggle");
    expect(rowIds()).toHaveLength(3);
  });

  it("says why and how many matched, as every sidebar search (#8570)", async () => {
    await render([
      { ...typed, id: "tagged", name: "Nightly", tags: ["backup"] },
      { ...typed, id: "named", name: "Backup now", tags: [] },
    ]);
    expect(query("automation-search-count")?.textContent).toBe("");
    setSearch("backup");
    expect(query("automation-search-count")?.textContent).toBe("2 matches");
    // The name matched: no second line.
    expect(query("search-hit-automation-item-named")).toBeNull();
    // A tag matched: it shows under the name, its match marked.
    const line = query("search-hit-automation-item-tagged");
    expect(line?.textContent).toBe("backup");
    expect(line?.querySelector("mark.search-match")?.textContent).toBe("backup");
  });

  it("searches a closed list from the search above its header (#6431, #7904)", async () => {
    await render();
    const search = query("automation-search")!;
    const header = query("automation-list-header")!;
    // The one header order: the search comes before the list's section header.
    expect(search.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(search.getAttribute("placeholder")).toBe("Search automations");
    click("automation-list-toggle");
    expect(query("automation-list")).toBeNull();
    setSearch("sudo");
    expect(query("automation-list-toggle")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("hides All automations when the search matches none (#8175)", async () => {
    await render();
    setSearch("zzz-nothing");
    // Filtered to zero, the section hides; the search's block says so.
    expect(query("automation-list-header")).toBeNull();
    expect(query("automation-no-results")!.previousElementSibling?.className).toBe(
      "sidebar-search"
    );
    // History is not searched: it stays.
    expect(query("automation-history-header")).not.toBeNull();
    click("automation-clear-search-btn");
    expect(query("automation-list-header")).not.toBeNull();
  });

  it("says how the newest run went under the closed History's header (#6431)", async () => {
    await render();
    expect(query("automation-history-last")).toBeNull();
    act(() => useAppStore.setState({ automationRuns: [failedRun("workflow-1")] }));
    expect(query("automation-history-last")!.textContent).toMatch(/^Last: Failed · \S/);
    // It opens the runs, and is gone while they show.
    click("automation-history-last");
    expect(query("automation-history-list")).not.toBeNull();
    expect(query("automation-history-last")).toBeNull();
  });

  it("names an earlier failure behind a completed run until the History was open (#6448)", async () => {
    await render();
    const completed: AutomationRun = {
      ...failedRun("workflow-1"),
      id: "r-ok",
      status: "completed",
      error: undefined,
      endedAt: "2026-11-24T11:00:00Z",
    };
    act(() => useAppStore.setState({ automationRuns: [completed, failedRun("workflow-1")] }));
    const last = query("automation-history-last")!;
    expect(last.getAttribute("aria-label")).toMatch(/^Last: Completed · .+ · 1 new failure$/);
    const failed = query("automation-history-last-failed")!;
    expect(failed.textContent).toBe("1 new failure");
    // Since when, in its tooltip (#6492).
    expect(failed.getAttribute("title")).toBe("Failed since you last opened History");
    // Seen once the History was open: closed again, it names the newest run alone.
    click("automation-history-last");
    click("automation-history-toggle");
    expect(query("automation-history-last")!.getAttribute("aria-label")).toMatch(
      /^Last: Completed · [^·]+$/
    );
    expect(query("automation-history-last-failed")).toBeNull();
  });

  it("opens a closed list on the automation just saved (#6418)", async () => {
    await render();
    click("automation-list-toggle");
    act(() => useAutomationSections.getState().markSaved("workflow-1"));
    expect(query("automation-item-workflow-1")).not.toBeNull();
  });

  it("has no list header while there are no automations (#6418)", async () => {
    await render([]);
    expect(query("automation-list-header")).toBeNull();
    expect(query("automation-empty")).not.toBeNull();
  });

  it("offers Clear only while the runs it clears are in view", async () => {
    await render();
    // Closed, the header has no "…" at all: nothing destructive (#8180).
    expect(query("automation-history-header-overflow")).toBeNull();
    click("automation-history-toggle");
    expect(query("automation-history-header-overflow")).not.toBeNull();
    openMenu("automation-history-header-overflow");
    expect(query("automation-history-clear")).not.toBeNull();
  });
});

describe("keyboard and screen reader", () => {
  it("moves with the arrow keys, runs with Ctrl+Enter or Cmd+Enter and edits with Enter", async () => {
    await render();
    const first = query("automation-item-macro-1")!;
    act(() => first.focus());
    key(first, "ArrowDown");
    expect(document.activeElement).toBe(query("automation-item-workflow-1"));
    key(document.activeElement!, "Enter", { ctrlKey: true });
    expect(storeFns.runAutomation).toHaveBeenCalledWith("workflow-1");
    key(document.activeElement!, "Enter", { metaKey: true });
    expect(storeFns.runAutomation).toHaveBeenCalledTimes(2);
    key(document.activeElement!, "Enter");
    expect(storeFns.runAutomation).toHaveBeenCalledTimes(2);
    expect((query("automation-editor-name") as HTMLInputElement).value).toBe("Deploy prep");
    click("automation-editor-cancel");
    act(() => query("automation-item-workflow-1")!.focus());
    key(document.activeElement!, "End");
    expect(document.activeElement).toBe(query("automation-item-workflow-2"));
    key(document.activeElement!, "d");
    expect(document.activeElement).toBe(query("automation-item-workflow-1"));
  });

  it("runs the focused automation with Space, as a connection or a service (#9554)", async () => {
    await render();
    const row = query("automation-item-workflow-1")!;
    // Announced with the row's other keys.
    expect(row.getAttribute("aria-keyshortcuts")!.split(" ")).toContain("Space");
    act(() => row.focus());
    key(row, " ");
    expect(storeFns.runAutomation).toHaveBeenCalledWith("workflow-1");
    // A held-down Space runs it once.
    key(row, " ", { repeat: true });
    expect(storeFns.runAutomation).toHaveBeenCalledTimes(1);
    // The menu lists the key on Run, where every other row lists its keys.
    openAutomationRowMenu("workflow-1");
    const run = query("automation-menu-run-workflow-1")!;
    expect(run.querySelector(".ui-menu__shortcut")?.textContent).toBe("Space");
  });

  it("stops a running automation with Space, and shows the key on Stop (#9554)", async () => {
    setWorkflowRunViewForTest({
      run: {
        runId: "r1",
        workflowId: "workflow-1",
        workflowName: "Deploy prep",
        tabId: "tab-a",
        total: 1,
        completed: 0,
      },
      output: null,
    });
    await render();
    const row = query("automation-item-workflow-1")!;
    act(() => row.focus());
    key(row, " ");
    expect(storeFns.cancelWorkflowRun).toHaveBeenCalledWith();
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
    openAutomationRowMenu("workflow-1");
    const stop = query("automation-menu-stop-workflow-1")!;
    expect(stop.querySelector(".ui-menu__shortcut")?.textContent).toBe("Space");
  });

  it("leaves Enter and letters on a row's button to the button", async () => {
    await render();
    const start = query("automation-start-workflow-1")!;
    act(() => start.focus());
    key(start, "Enter");
    key(start, "Enter", { ctrlKey: true });
    key(start, "s");
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
    expect(query("automation-editor-dialog")).toBeNull();
    expect(document.activeElement).toBe(start);
  });

  it("keeps the keys of an open menu in the menu", async () => {
    await render();
    openAutomationRowMenu("workflow-1");
    const entry = query("automation-menu-schedule-workflow-1")!;
    act(() => entry.focus());
    key(entry, "ArrowUp");
    key(entry, "Home");
    expect(document.activeElement!.getAttribute("role")).not.toBe("treeitem");
    key(entry, "Enter");
    expect(storeFns.openScheduleEditor).toHaveBeenCalledTimes(1);
    expect(storeFns.runAutomation).not.toHaveBeenCalled();
  });

  it("names the list, every row with its state, and every control with its automation", async () => {
    await render();
    act(() => useAppStore.setState({ automationRuns: [failedRun("workflow-1")] }));
    expect(query("automation-list")!.getAttribute("aria-label")).toBe("Automations");
    const label = (id: string) => query(id)!.getAttribute("aria-label");
    expect(label("automation-item-macro-1")).toBe("Sudo login");
    expect(label("automation-item-workflow-1")).toBe("Deploy prep, Failed");
    expect(label("automation-item-workflow-2")).toBe("Answer on match, Triggers on");
    expect(label("automation-more-macro-1")).toBe("More actions for Sudo login");
    // Every button in the sidebar has a name.
    for (const button of query("automation-sidebar")!.querySelectorAll("button")) {
      const name = button.getAttribute("aria-label") ?? button.textContent ?? "";
      expect(name.trim(), button.outerHTML).not.toBe("");
    }
  });

  it.each([
    ["with automations", library],
    ["empty", []],
  ])("has no a11y violations %s", async (_name, automations) => {
    await render(automations);
    act(() => useAppStore.setState({ automationRuns: [failedRun("workflow-1")] }));
    click("schedules-section-toggle");
    click("automation-history-toggle");
    // The failed row's reason line stands in the tree hidden, its steps
    // pointer-only: the row says it and its menu has the steps (#9338).
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});
