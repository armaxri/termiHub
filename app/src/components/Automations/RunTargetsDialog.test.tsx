/**
 * Tests for the run picker (#5818, slice 5): every target kind, the live
 * markers of the hand-picked list, the multi-terminal confirmation that names
 * every terminal and ignores Enter, the parallel toggle, and the remembered
 * last choice.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

import { RunTargetsDialog, type RunPickerAutomation } from "./RunTargetsDialog";
import { resetRememberedRunTargetChoice } from "./runTargetChoice";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import { offReasonOf } from "@/test/offReason";

setupSettingsRegion();

let container: HTMLDivElement;
let root: Root;

const deploy: RunPickerAutomation = { id: "m1", name: "Deploy", stepCount: 2 };

function term(id: string, sessionId: string | null, connectionId?: string): TerminalTab {
  return {
    id,
    sessionId,
    title: `host-${id}`,
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: {} },
    panelId: "leaf-1",
    isActive: id === "a",
    connectionId,
  };
}

/** The automation the picker runs, with `steps`. */
const stored = (steps: AutomationStep[]): Automation => ({
  id: "m1",
  name: "Deploy",
  tags: [],
  steps,
  triggers: [],
  createdAt: "",
  updatedAt: "",
});

function seedTabs(tabs: TerminalTab[]) {
  const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs, activeTabId: tabs[0].id };
  seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (testId: string) => act(() => q(testId).click());
const runButton = () => q("run-targets-run") as HTMLButtonElement;

/** Press Enter like a browser: the keydown, then the focused button's own click. */
function pressEnter(testId: string) {
  const el = q(testId);
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  act(() => {
    el.dispatchEvent(event);
  });
  if (!event.defaultPrevented && el instanceof HTMLButtonElement) act(() => el.click());
}

function render(
  onRun = vi.fn(),
  automations: RunPickerAutomation[] = [deploy],
  open = true,
  startOnActive = false
): typeof onRun {
  act(() => {
    root.render(
      <RunTargetsDialog
        open={open}
        automations={automations}
        automationLabel="Macro"
        emptyText="No macros saved yet."
        startOnActive={startOnActive}
        onOpenChange={() => {}}
        onRun={onRun}
      />
    );
  });
  return onRun;
}

describe("RunTargetsDialog (#5818 slice 5)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    resetRememberedRunTargetChoice();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("defaults to this terminal and runs without a confirmation", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b")]);
    const onRun = render();
    expect(document.body.textContent).toContain("Run “Deploy”");
    expect(q("run-targets-target-active").getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).toContain("This terminal (host-a)");
    expect(runButton().textContent).toBe("Run");
    click("run-targets-run");
    expect(onRun).toHaveBeenCalledWith("m1", ["a"], { parallel: true });
  });

  it("says to open a terminal when there is none", () => {
    seedTabs([{ ...term("a", null), contentType: "settings" }]);
    render();
    expect(document.body.textContent).toContain("This terminal (none active)");
    expect(document.body.textContent).toContain("No terminal is connected. Open one first.");
    expect(offReasonOf(runButton())).toBe("No terminal is connected. Open one first.");
  });

  it("says this terminal's state in a refused run's words (#9029)", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b")]);
    useAppStore.setState({ windowLabel: "main" });
    useAppStore.getState().setSessionOwners({ "s-a": "win-2" });
    render();
    expect(document.body.textContent).toContain(
      "This terminal is not connected: Taken over by Window 2."
    );
    expect(offReasonOf(runButton())).toBe(
      "This terminal is not connected: Taken over by Window 2."
    );
  });

  it("counts live terminals for this panel and all terminals", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b"), term("c", null)]);
    render();
    // Without a split that would be the same choice twice.
    expect(q("run-targets-target-panel")).toBeNull();
    expect(document.body.textContent).toContain("All terminals: host-a, host-b");
    // Broadcast is off, so its option is not offered.
    expect(q("run-targets-target-broadcast")).toBeNull();
  });

  it("confirms a multi-terminal run by naming every terminal, ignoring Enter", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b")]);
    const onRun = render();
    click("run-targets-target-all");
    expect(runButton().textContent).toBe("Run on 2 terminals…");
    click("run-targets-run");
    expect(onRun).not.toHaveBeenCalled();

    const list = q("run-targets-confirm-list");
    expect(list.textContent).toContain("host-a");
    expect(list.textContent).toContain("host-b");
    expect(q("run-targets-confirm-step").textContent).toContain(
      "“Deploy” will run on 2 terminals at the same time"
    );
    act(() => {
      q("run-targets-dialog").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    });
    expect(onRun).not.toHaveBeenCalled();

    expect(runButton().textContent).toBe("Run on 2 terminals");
    click("run-targets-run");
    expect(onRun).toHaveBeenCalledWith("m1", ["a", "b"], { parallel: true });
  });

  it("Back leaves the confirmation without running", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b")]);
    const onRun = render();
    click("run-targets-target-all");
    click("run-targets-run");
    click("run-targets-cancel");
    expect(q("run-targets-confirm-step")).toBeNull();
    expect(onRun).not.toHaveBeenCalled();
  });

  it("runs one after another when Run in parallel is turned off", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b")]);
    const onRun = render();
    // One terminal has nothing to run in parallel with.
    expect(q("run-targets-parallel")).toBeNull();
    click("run-targets-target-all");
    expect(q("run-targets-parallel").getAttribute("aria-checked")).toBe("true");
    click("run-targets-parallel");
    click("run-targets-run");
    expect(q("run-targets-confirm-step").textContent).toContain("one after another");
    click("run-targets-run");
    expect(onRun).toHaveBeenCalledWith("m1", ["a", "b"], { parallel: false });
  });

  it("lists every terminal with its live state when picking terminals", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b"), term("c", null)]);
    const onRun = render();
    click("run-targets-target-pick");
    const list = q("run-targets-terminal-list");
    expect(list.querySelectorAll(".status-dot--connected")).toHaveLength(2);
    expect(list.querySelectorAll(".ui-pick-row__reason")).toHaveLength(1);
    // The active terminal starts picked; a not-connected one cannot be picked.
    expect(q("run-targets-terminal-a").getAttribute("aria-checked")).toBe("true");
    expect((q("run-targets-terminal-c") as HTMLButtonElement).disabled).toBe(true);
    click("run-targets-terminal-b");
    click("run-targets-run");
    click("run-targets-run");
    expect(onRun).toHaveBeenCalledWith("m1", ["a", "b"], { parallel: true });
  });

  it("says in words why a not-connected terminal cannot be picked (#9950)", () => {
    seedTabs([term("a", "s-a"), term("c", null)]);
    render();
    click("run-targets-target-pick");
    // The greyed row says its state in visible text, not by the dot alone,
    // through the shared pick row's disabled reason.
    const box = q("run-targets-terminal-c") as HTMLButtonElement;
    expect(box.disabled).toBe(true);
    const word = q("run-targets-terminal-c-reason");
    expect(word.textContent).toBe("Not connected");
    expect(box.getAttribute("aria-describedby")).toBe(word.id);
    // The dot stays, beside the name.
    const row = box.closest("li")!;
    expect(row.classList.contains("ui-pick-row")).toBe(true);
    expect(row.querySelector(".status-dot--disconnected")).not.toBeNull();
    // A live terminal needs no word.
    expect(q("run-targets-terminal-a-reason")).toBeNull();
    expect(
      q("run-targets-terminal-a").closest("li")!.querySelector(".status-dot--connected")
    ).not.toBeNull();
  });

  it("runs on a saved broadcast group's live members", () => {
    seedTabs([term("a", "s-a", "c1"), term("b", "s-b", "c2"), term("c", "s-c", "c3")]);
    seedSettings({ broadcastGroups: [{ id: "g1", name: "web", connectionIds: ["c1", "c3"] }] });
    const onRun = render();
    click("run-targets-target-group");
    expect(q("run-targets-group").textContent).toContain("web (2)");
    click("run-targets-run");
    click("run-targets-run");
    expect(onRun).toHaveBeenCalledWith("m1", ["a", "c"], { parallel: true });
  });

  it("disables Run and says why when the choice reaches no live terminal", () => {
    seedTabs([term("a", "s-a", "c1")]);
    seedSettings({ broadcastGroups: [{ id: "g1", name: "db", connectionIds: ["c9"] }] });
    render();
    click("run-targets-target-group");
    expect(q("run-targets-hint").textContent).toBe("No live terminals in this choice.");
    // Off with a reason (#9970): the greyed-out Run says why, in the same words.
    expect(offReasonOf(runButton())).toBe("No live terminals in this choice.");
    const onRun = render();
    pressEnter("run-targets-run");
    expect(onRun).not.toHaveBeenCalled();
  });

  it("asks to tick a terminal when live ones are listed but none is ticked (#9970)", () => {
    // This terminal is not connected, so Pick terminals opens with nothing ticked.
    seedTabs([term("a", null), term("b", "s-b")]);
    render();
    click("run-targets-target-pick");
    expect(q("run-targets-hint").textContent).toBe("Tick the terminals to run it on.");
    expect(offReasonOf(runButton())).toBe("Tick the terminals to run it on.");
    expect(document.body.textContent).not.toContain("No live terminals");
    // Ticking the live one turns Run on, and the line goes.
    click("run-targets-terminal-b");
    expect(q("run-targets-hint")).toBeNull();
    expect(offReasonOf(runButton())).toBeNull();
    expect(runButton().disabled).toBe(false);
    // Unticking it asks again.
    click("run-targets-terminal-b");
    expect(offReasonOf(runButton())).toBe("Tick the terminals to run it on.");
  });

  it("says no listed terminal is connected when none is live (#9970)", () => {
    seedTabs([term("a", null), term("b", null)]);
    render();
    click("run-targets-target-pick");
    expect(q("run-targets-hint").textContent).toBe(
      "No terminal here is connected. Connect one first."
    );
    expect(offReasonOf(runButton())).toBe("No terminal here is connected. Connect one first.");
  });

  it("disables Run for an automation without steps", () => {
    seedTabs([term("a", "s-a")]);
    render(vi.fn(), [{ id: "m0", name: "Empty", stepCount: 0 }]);
    expect(offReasonOf(runButton())).toBe("This automation has no steps to run.");
    expect(q("run-targets-hint").textContent).toBe("This automation has no steps to run.");
  });

  it("offers a selector when there are several automations, and an empty state for none", () => {
    seedTabs([term("a", "s-a")]);
    render(vi.fn(), [deploy, { id: "m2", name: "Backup", stepCount: 1 }]);
    expect(q("run-targets-automation")).not.toBeNull();
    render(vi.fn(), []);
    expect(q("run-targets-empty").textContent).toContain("No macros saved yet.");
    expect(runButton().disabled).toBe(true);
  });

  it("opens on the last choice made", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b")]);
    const onRun = render();
    click("run-targets-target-all");
    click("run-targets-run");
    click("run-targets-run");
    expect(onRun).toHaveBeenCalledTimes(1);

    render(onRun, [deploy], false);
    render(onRun, [deploy], true);
    expect(q("run-targets-target-all").getAttribute("aria-checked")).toBe("true");
  });

  it("opened from a tab's menu, starts on this terminal over the last choice (#7159)", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b")]);
    const onRun = render();
    click("run-targets-target-all");
    click("run-targets-run");
    click("run-targets-run");

    render(onRun, [deploy], false);
    render(onRun, [deploy], true, true);
    expect(q("run-targets-target-active").getAttribute("aria-checked")).toBe("true");
    click("run-targets-run");
    expect(onRun).toHaveBeenLastCalledWith("m1", ["a"], { parallel: true });
  });

  it("Run again… of a partial failure starts on Pick with only the failed terminals (#8583)", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b"), term("c", "s-c")]);
    const onRun = render();
    click("run-targets-target-all");
    click("run-targets-run");
    click("run-targets-run");
    render(onRun, [deploy], false);

    act(() => {
      root.render(
        <RunTargetsDialog
          open
          automations={[deploy]}
          emptyText="No macros saved yet."
          pickTabIds={["b", "c"]}
          onOpenChange={() => {}}
          onRun={onRun}
        />
      );
    });
    expect(q("run-targets-target-pick").getAttribute("aria-checked")).toBe("true");
    expect(q("run-targets-terminal-a").getAttribute("aria-checked")).toBe("false");
    expect(q("run-targets-terminal-b").getAttribute("aria-checked")).toBe("true");
    expect(q("run-targets-terminal-c").getAttribute("aria-checked")).toBe("true");
    click("run-targets-run");
    click("run-targets-run");
    expect(onRun).toHaveBeenLastCalledWith("m1", ["b", "c"], { parallel: true });

    // The one-off pick is not remembered: the next open is on All terminals again.
    render(onRun, [deploy], false);
    render(onRun, [deploy], true);
    expect(q("run-targets-target-all").getAttribute("aria-checked")).toBe("true");
  });

  it("one Enter on Run opens the confirmation and never passes it", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b")]);
    const onRun = render();
    click("run-targets-target-all");
    pressEnter("run-targets-run");
    expect(q("run-targets-confirm-step")).not.toBeNull();
    expect(onRun).not.toHaveBeenCalled();
    pressEnter("run-targets-run");
    expect(onRun).not.toHaveBeenCalled();
  });

  it("Enter on Cancel does not run; Enter on a target choice does", () => {
    seedTabs([term("a", "s-a")]);
    const onRun = render();
    pressEnter("run-targets-cancel");
    expect(onRun).not.toHaveBeenCalled();
    pressEnter("run-targets-target-active");
    expect(onRun).toHaveBeenCalledTimes(1);
  });

  it("confirms with each terminal's machine and what is typed", () => {
    const at = (id: string, host: string): TerminalTab => ({
      ...term(id, `s-${id}`),
      config: { type: "ssh", config: { host, username: "ops" } },
    });
    seedTabs([at("a", "web-1"), at("b", "web-2")]);
    useAppStore.setState(
      automationLibraryState([stored([{ kind: "send-command", command: "make deploy" }])])
    );
    render();
    click("run-targets-target-all");
    click("run-targets-run");
    const list = q("run-targets-confirm-list").textContent;
    expect(list).toContain("ops@web-1");
    expect(list).toContain("ops@web-2");
    expect(q("run-targets-confirm-steps").textContent).toContain("Run command: make deploy");
  });

  it("says why it cannot run instead of running", () => {
    seedTabs([term("a", "s-a")]);
    useAppStore.setState(
      automationLibraryState([stored([{ kind: "run-local-process", program: "make", args: [] }])])
    );
    const onRun = render();
    expect(runButton().disabled || runButton().getAttribute("aria-disabled") === "true").toBe(true);
    expect(q("run-targets-dialog").textContent).toContain("Blocked · ");
    pressEnter("run-targets-target-active");
    expect(onRun).not.toHaveBeenCalled();
  });

  it("says before the run that a tolerated deleted automation will be skipped (#6937)", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b")]);
    useAppStore.setState(
      automationLibraryState([
        stored([
          { kind: "send-command", command: "make deploy" },
          { kind: "run-automation", automationId: "gone", continueOnError: true },
        ]),
      ])
    );
    const onRun = render();
    expect(q("run-targets-notice").textContent).toBe(
      "Step 2 runs a deleted automation and will be skipped. The other steps run."
    );
    expect(runButton().disabled).toBe(false);
    // The multi-terminal confirmation says it too, before anything is typed.
    click("run-targets-target-all");
    click("run-targets-run");
    expect(q("run-targets-confirm-step").textContent).toContain(
      "Step 2 runs a deleted automation and will be skipped."
    );
    click("run-targets-run");
    expect(onRun).toHaveBeenCalledWith("m1", ["a", "b"], { parallel: true });
  });

  it("shows no skip notice when the run is refused for the deleted automation (#6925)", () => {
    seedTabs([term("a", "s-a")]);
    useAppStore.setState(
      automationLibraryState([stored([{ kind: "run-automation", automationId: "gone" }])])
    );
    render();
    expect(q("run-targets-notice")).toBeNull();
    expect(q("run-targets-hint").textContent).toContain("Blocked · ");
  });

  it("a double click on Run does not pass the confirmation", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b")]);
    const onRun = render();
    click("run-targets-target-all");
    for (const detail of [1, 2]) {
      act(() => {
        runButton().dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
      });
    }
    expect(q("run-targets-confirm-step")).not.toBeNull();
    expect(onRun).not.toHaveBeenCalled();
  });

  it("runs only the terminals the confirmation named when another one connects", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b"), term("c", null)]);
    const onRun = render();
    click("run-targets-target-all");
    click("run-targets-run");
    act(() => seedTabs([term("a", "s-a"), term("b", "s-b"), term("c", "s-c")]));
    expect(q("run-targets-confirm-list").textContent).not.toContain("host-c");
    click("run-targets-run");
    expect(onRun).toHaveBeenCalledWith("m1", ["a", "b"], { parallel: true });
  });

  it("keeps the choice when the library reloads while the dialog is open", () => {
    seedTabs([term("a", "s-a"), term("b", "s-b")]);
    const onRun = render();
    click("run-targets-target-all");
    render(onRun, [{ ...deploy }]);
    expect(q("run-targets-target-all").getAttribute("aria-checked")).toBe("true");
  });
});
