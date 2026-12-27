/**
 * The status bar's Automations chip (#9552): while any automation runs, the
 * bar says so, in the waiting tone while one waits, and its menu shows or
 * stops each run.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore, type MacroPlaybackState } from "@/store/appStore";
import { setWorkflowRunViewForTest, type WorkflowRunViewInput } from "@/store/workflowRunBridge";
import type { Automation } from "@/types/generated/Automation";
import { useAutomationSections } from "@/components/AutomationSidebar/automationSections";
import { withTooltip } from "@/test/tooltip";
import { openMenu } from "@/test/automationRowMenu";
import { flushAsync } from "@/test/flushAsync";
import { AutomationRunStatus } from "./AutomationRunStatus";

const automation = (id: string, name: string) => ({ id, name }) as Automation;

const run = (runId: string, workflowId: string, tabId: string, completed = 1) => ({
  runId,
  workflowId,
  workflowName: workflowId,
  tabId,
  label: tabId,
  total: 3,
  completed,
});

function setRuns(view: Partial<WorkflowRunViewInput>) {
  act(() => setWorkflowRunViewForTest({ run: null, output: null, ...view }));
}

function playback(over: Partial<MacroPlaybackState> = {}): MacroPlaybackState {
  return { macroId: "keys", macroName: "Keys", tabId: "zsh", total: 10, played: 4, ...over };
}

describe("AutomationRunStatus (#9552)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const chip = () =>
    document.querySelector<HTMLButtonElement>('[data-testid="automation-run-status"]');
  const item = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const render = async () => {
    await act(async () => root.render(withTooltip(<AutomationRunStatus />)));
    await flushAsync();
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({
      automations: [automation("health", "Health check"), automation("keys", "Deploy keys")],
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setWorkflowRunViewForTest({ run: null, output: null });
    useAppStore.setState(useAppStore.getInitialState());
    useAutomationSections.setState(useAutomationSections.getInitialState());
  });

  it("renders nothing while no automation runs", async () => {
    await render();
    expect(chip()).toBeNull();
  });

  it("says one run's step, its count first, in the running tone", async () => {
    setRuns({ runs: [run("r1", "health", "bash")] });
    await render();
    expect(chip()!.textContent).toBe("1 automation running · step 2 of 3");
    expect(chip()!.getAttribute("aria-label")).toBe(
      "1 automation running · step 2 of 3. Click to show or stop it."
    );
    expect(chip()!.classList.contains("run-tone--running")).toBe(true);
    expect(chip()!.hasAttribute("data-status-warning")).toBe(false);
  });

  it("counts several automations, and one on several terminals", async () => {
    setRuns({ runs: [run("r1", "health", "bash"), run("r2", "health", "zsh")] });
    await render();
    expect(chip()!.textContent).toBe("1 automation running on 2 terminals");
    act(() => useAppStore.setState({ macroPlayback: playback() }));
    expect(chip()!.textContent).toBe("2 automations running");
    // The keys of its menu's per-run entries, for the system test (#9567).
    expect(chip()!.getAttribute("data-run-keys")).toBe("r1 r2 zsh");
  });

  it("takes the waiting tone while a run waits for the user", async () => {
    setRuns({ runs: [run("r1", "health", "bash")] });
    useAppStore.setState({
      automationWaits: [
        {
          runId: "r1",
          tabId: "bash",
          tabTitle: "bash",
          automationName: "Health check",
          until: Date.now() + 60_000,
          stillAsking: false,
        },
      ],
    });
    await render();
    expect(chip()!.textContent).toBe("1 automation running · step 2 of 3 waits for you");
    expect(chip()!.classList.contains("run-tone--waiting")).toBe(true);
    expect(chip()!.getAttribute("data-status-warning")).toBe("true");
  });

  it("shows and stops each run from its menu, and opens Automations", async () => {
    const cancelWorkflowRun = vi.fn();
    const cancelMacroPlaybackOnTab = vi.fn();
    const cancelMacroPlayback = vi.fn();
    const setSidebarView = vi.fn();
    useAppStore.setState({
      cancelWorkflowRun,
      cancelMacroPlaybackOnTab,
      cancelMacroPlayback,
      setSidebarView,
      macroPlayback: playback(),
    });
    setRuns({ runs: [run("r1", "health", "bash")] });
    await render();

    openMenu("automation-run-status");
    const menu = item("automation-run-status-menu")!;
    expect(menu.textContent).toContain("Health check");
    expect(menu.textContent).toContain("Deploy keys");
    expect(item("automation-run-status-show-r1")!.textContent).toBe("Show bash (step 2 of 3)");
    expect(item("automation-run-status-show-zsh")!.textContent).toBe("Show Terminal (40 % typed)");

    act(() => item("automation-run-status-stop-r1")!.click());
    expect(cancelWorkflowRun).toHaveBeenCalledWith("r1");

    openMenu("automation-run-status");
    act(() => item("automation-run-status-open")!.click());
    expect(setSidebarView).toHaveBeenCalledWith("automations");
  });

  it("offers the output of a run whose step runs a program on this computer", async () => {
    setRuns({
      runs: [run("r1", "health", "bash")],
      output: {
        runId: "r1",
        workflowId: "health",
        workflowName: "Health check",
        program: "make",
        args: [],
        status: "running",
      },
    });
    await render();
    openMenu("automation-run-status");
    const output = item("automation-run-status-output-r1");
    expect(output?.textContent).toBe("Show output");
    const before = useAutomationSections.getState().outputRevealed;
    act(() => output!.click());
    expect(useAutomationSections.getState().outputRevealed).toBe(before + 1);
  });
});
