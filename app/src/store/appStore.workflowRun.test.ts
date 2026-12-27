/**
 * Tests for the workflow *run* orchestration (#1852) — the epic foundation's
 * end-to-end path — now driving the **authoritative** `workflow-run@<clientId>`
 * projection region (#2206 reducer-removal).
 *
 * Pins `runWorkflow` / `cancelWorkflowRun`: an authored `send-command` workflow
 * run against a connected terminal streams each command (with a trailing
 * newline) through the registered `send_input` injector in order, live progress
 * is tracked and cleared, a run can be cancelled, and the guards (missing
 * workflow, empty workflow, no connected terminal, exited terminal) surface a
 * recoverable toast instead of injecting. Also covers the CRUD + import actions.
 * The injector, terminal, and backend are mocked so no real session is needed.
 *
 * The run progress + output-panel status are read from an in-memory twin of the
 * Rust `WorkflowRunStore` (fed by the dispatched `workflow.*` intents); the
 * output panel's streamed `lines` / `exitCode` / `timedOut` are read from the
 * bridge's frontend-owned content store. appStore holds no workflow-run slice.
 */
import type { AppSettings } from "@/types/connection";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import type { Workflow, WorkflowStep } from "@/types/workflow";
import type { Macro } from "@/types/macro";
import type {
  FrameHandler,
  Intent,
  IntentAck,
  ProjectionFrame,
  SnapshotFrame,
  Subscription,
  Transport,
} from "@/services/transport";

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
  saveSettings: vi.fn(async (doc: AppSettings) =>
    (await import("@/test/savedSettingsFold")).fakeSaveSettings(doc)
  ),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

// The automation store's IPC (#5818, slice 4): a saved automation lands in
// `savedWorkflows` as its workflow view, a recorded run in `recordedRuns` or, for a
// playback of typed keys, in `recordedMacroRuns`, and `apiRecordWorkflowRun` sees
// each of the former.
const savedWorkflows: Workflow[] = [];
const recordedRuns: import("@/types/generated/AutomationRun").AutomationRun[] = [];
const recordedMacroRuns: import("@/types/generated/AutomationRun").AutomationRun[] = [];
const apis = vi.hoisted(() => ({
  apiListWorkflows: vi.fn(),
  apiDeleteWorkflow: vi.fn((_id: string) => Promise.resolve()),
  apiRecordWorkflowRun: vi.fn(),
  apiListWorkflowRuns: vi.fn(),
  apiClearWorkflowRunHistory: vi.fn((_ids?: string[]) => Promise.resolve([] as unknown)),
}));
vi.mock("@/services/automationApi", async () => {
  const views = await vi.importActual<typeof import("./slices/automationViews")>(
    "./slices/automationViews"
  );
  const allRuns = () => [...recordedRuns, ...recordedMacroRuns];
  apis.apiListWorkflows.mockImplementation(() => Promise.resolve([...savedWorkflows]));
  apis.apiRecordWorkflowRun.mockImplementation((run: (typeof recordedRuns)[number]) => {
    recordedRuns.unshift(run);
    return Promise.resolve(allRuns());
  });
  apis.apiListWorkflowRuns.mockImplementation(() => Promise.resolve(allRuns()));
  apis.apiClearWorkflowRunHistory.mockImplementation((ids?: string[]) => {
    const keep = recordedRuns.filter((r) => ids !== undefined && !ids.includes(r.id));
    recordedRuns.length = 0;
    recordedRuns.push(...keep);
    return Promise.resolve(allRuns());
  });
  return {
    listAutomations: vi.fn(async () => {
      const list = await apis.apiListWorkflows();
      return Array.isArray(list) ? list.map((w: Workflow) => views.workflowToAutomation(w)) : list;
    }),
    getAutomation: vi.fn(() => Promise.reject(new Error("not found"))),
    saveAutomation: vi.fn((a: import("@/types/generated/Automation").Automation) => {
      savedWorkflows.push(views.automationToWorkflow(a));
      return Promise.resolve(a);
    }),
    importAutomation: vi.fn((a: import("@/types/generated/Automation").Automation) => {
      savedWorkflows.push(views.automationToWorkflow(a));
      return Promise.resolve(a);
    }),
    deleteAutomation: (id: string) => apis.apiDeleteWorkflow(id),
    listAutomationRuns: () => apis.apiListWorkflowRuns(),
    recordAutomationRun: (run: import("@/types/generated/AutomationRun").AutomationRun) => {
      // A playback of typed keys counts its targets.
      if (run.targetCount === undefined) return apis.apiRecordWorkflowRun(run);
      recordedMacroRuns.unshift(run);
      return Promise.resolve(allRuns());
    },
    clearAutomationRunHistory: (ids?: string[]) => apis.apiClearWorkflowRunHistory(ids),
  };
});
const {
  apiListWorkflows,
  apiDeleteWorkflow,
  apiRecordWorkflowRun,
  apiListWorkflowRuns,
  apiClearWorkflowRunHistory,
} = apis;

// The guarded local-process backend (#1857) is mocked so no Tauri command runs;
// `invokeRunLocalProcess` records what it was asked to spawn.
const invokeRunLocalProcess = vi.fn((_args: { program: string; args: string[] }) =>
  Promise.resolve({ exitCode: 0 as number | null, timedOut: false, cancelled: false })
);
const confirmLocalProcess = vi.fn((..._args: unknown[]) => Promise.resolve());
const cancelLocalProcess = vi.fn((_runId: string) => Promise.resolve(true));
// The last-registered streamed-output handler (#1865), so a test can push
// stdout/stderr chunks through the same seam #1857 emits them on.
type LocalProcessOutputChunk = { runId: string; stream: "stdout" | "stderr"; line: string };
let localProcessOutputHandler: ((chunk: LocalProcessOutputChunk) => void) | null = null;
const subscribeLocalProcessOutput = vi.fn(
  (_runId: string, onChunk: (chunk: LocalProcessOutputChunk) => void) => {
    localProcessOutputHandler = onChunk;
    return Promise.resolve(() => {
      localProcessOutputHandler = null;
    });
  }
);
// The run-script `sourcePath` read seam (#4310): records every local path read.
const localReadFile = vi.fn((_path: string) => Promise.resolve("from-disk-1\nfrom-disk-2"));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  localReadFile: (path: string) => localReadFile(path),
  // The other window takes a moved tab (#9028).
  sendHandoffToWindow: vi.fn(() => Promise.resolve()),
  focusWindow: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/localProcessApi", () => ({
  // The backend's rule, over the seeded settings: the program as written or its file.
  checkLocalProcess: vi.fn(async (program: string) => {
    const { currentSettingsView } = await import("@/store/settingsBridge");
    const list = currentSettingsView().workflowLocalProcessAllowlist ?? [];
    const path = `/bin/${program}`;
    return list.includes(program) || list.includes(path)
      ? { status: "allowed", path }
      : {
          status: "ask",
          path,
          reason: `"${program}" (${path}) is not an allowed program.`,
          remember: "program",
          imported: [],
          interpreter: false,
        };
  }),
  confirmLocalProcess: (...args: unknown[]) => confirmLocalProcess(...args),
  invokeRunLocalProcess: (args: { program: string; args: string[] }) => invokeRunLocalProcess(args),
  cancelLocalProcess: (runId: string) => cancelLocalProcess(runId),
  subscribeLocalProcessOutput: (runId: string, onChunk: (chunk: LocalProcessOutputChunk) => void) =>
    subscribeLocalProcessOutput(runId, onChunk),
}));

import { useAppStore } from "./appStore";
import { setWorkflowRunViewForTest } from "./workflowRunBridge";
import { LOCAL_PROCESS_REASON } from "@/utils/localProcessGate";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import { automationLibraryState } from "./slices/automationStoreState";
import { runWorkflowOnTarget } from "./slices/workflowRunOnTarget";
import { workflowToAutomation } from "./slices/automationViews";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { serializeAutomations } from "@/services/automationFileIo";
import { checkLocalProcess } from "@/services/localProcessApi";
import { currentSettingsView } from "./settingsBridge";
import {
  appendWorkflowOutputLine,
  currentWorkflowOutputContent,
  dispatchWorkflowOutputOpened,
  openWorkflowOutputContent,
  setWorkflowTransportForTest,
  stopWorkflowSubscription,
} from "./workflowRunBridge";
import { seedConnectionsRegion, setupConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import {
  connected,
  disconnected,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { registerTerminalInputInjector } from "@/services/macroPlayback";
import {
  onConnectDispatchRecordCount,
  resetOnConnectDispatchState,
} from "@/services/workflowTriggers";
import { toast } from "@/components/ui";
import { WORKFLOW_FANOUT_CONCURRENCY } from "./slices/workflowFanout";
import { executeScheduledRun } from "./scheduledRuns";
import { canStopScheduledRun } from "./scheduledRunStops";
import { ensureSessionSubscribed } from "./sessionBridge";
import { activeWorkflowRunCount } from "./slices/workflowRunOnTarget";
import { setAttentionWindowForTest } from "@/utils/windowAttention";
import type { ScheduleFire } from "@/types/schedule";

setupSettingsRegion();
setupConnectionsRegion();

// ── In-memory twin of the Rust WorkflowRunStore (client-scoped) ────────────────

interface Run {
  runId: string;
  workflowId: string;
  workflowName: string;
  tabId: string;
  label: string | null;
  total: number;
  completed: number;
}
interface Output {
  runId: string | null;
  workflowId: string;
  workflowName: string;
  program: string;
  args: string[];
  status: "running" | "completed" | "cancelled" | "failed";
  error: string | null;
}
interface ClientState {
  runs: Run[];
  output: Output | null;
}
interface RegionView {
  run: Run | null;
  runs: Run[];
  output: Output | null;
}

/** A transport double that applies `workflow.*` intents with the same semantics as
 * the Rust `WorkflowRunStore`, keyed by `clientId`, fanning the client's region
 * snapshot to subscribers on every mutation. */
class WorkflowStoreTransport implements Transport {
  dispatched: Intent[] = [];
  private clients = new Map<string, ClientState>();
  private version = 0;
  private handlers = new Map<string, FrameHandler[]>();

  async dispatch(intent: Intent): Promise<IntentAck> {
    this.dispatched.push(intent);
    this.apply(intent);
    this.version += 1;
    this.fan(intent.clientId);
    return {
      intentId: intent.intentId,
      status: "accepted",
      produced: [{ region: this.region(intent.clientId), version: this.version }],
    };
  }

  private state(clientId: string): ClientState {
    let s = this.clients.get(clientId);
    if (!s) {
      s = { runs: [], output: null };
      this.clients.set(clientId, s);
    }
    return s;
  }

  private apply(intent: Intent): void {
    const p = intent.payload as Record<string, unknown>;
    const s = this.state(intent.clientId);
    switch (intent.kind) {
      case "workflow.runStarted": {
        const runId = (p.runId as string | undefined) ?? "legacy";
        const run: Run = {
          runId,
          workflowId: p.workflowId as string,
          workflowName: p.workflowName as string,
          tabId: p.tabId as string,
          label: (p.label as string | undefined) ?? null,
          total: p.total as number,
          completed: 0,
        };
        if (p.runId === undefined) s.runs = [run];
        else {
          const at = s.runs.findIndex((r) => r.runId === runId);
          if (at >= 0) s.runs[at] = run;
          else s.runs.push(run);
        }
        if (!p.preserveOutput) s.output = null;
        break;
      }
      case "workflow.stepAdvanced": {
        for (const r of s.runs) {
          const matches =
            p.runId !== undefined
              ? r.runId === p.runId
              : r.workflowId === p.workflowId && r.tabId === p.tabId;
          if (matches) r.completed = p.completed as number;
        }
        break;
      }
      case "workflow.outputOpened": {
        s.output = {
          runId: (p.runId as string | undefined) ?? null,
          workflowId: p.workflowId as string,
          workflowName: p.workflowName as string,
          program: p.program as string,
          args: ((p.args as string[] | undefined) ?? []).slice(),
          status: "running",
          error: null,
        };
        break;
      }
      case "workflow.runCompleted":
        this.finishRun(s, p.runId as string | undefined, "completed", null);
        break;
      case "workflow.runCancelled":
        this.finishRun(s, p.runId as string | undefined, "cancelled", null);
        break;
      case "workflow.runFailed":
        this.finishRun(s, p.runId as string | undefined, "failed", (p.error as string) ?? null);
        break;
      case "workflow.dismissOutput":
        s.output = null;
        break;
      default:
        break;
    }
  }

  private finishRun(
    s: ClientState,
    runId: string | undefined,
    outcome: "completed" | "cancelled" | "failed",
    error: string | null
  ): void {
    const settled = s.runs.filter((r) => runId === undefined || r.runId === runId);
    if (settled.length === 0) return; // not in flight → leave the panel as-is
    s.runs = s.runs.filter((r) => !settled.includes(r));
    const owned =
      s.output !== null &&
      (s.output.runId === null || settled.some((r) => r.runId === s.output?.runId));
    if (s.output && owned) {
      s.output.status = outcome;
      s.output.error = outcome === "failed" ? error : null;
    }
  }

  regionView(clientId: string): RegionView {
    const s = this.state(clientId);
    return structuredClone({
      run: s.runs[s.runs.length - 1] ?? null,
      runs: s.runs,
      output: s.output,
    });
  }

  /** The single client's region view (there is one per-session client id). */
  onlyRegionView(): RegionView {
    const [clientId] = [...this.clients.keys()];
    return this.regionView(clientId ?? "");
  }

  kinds(): string[] {
    return this.dispatched.map((i) => i.kind);
  }

  private region(clientId: string): string {
    return `workflow-run@${clientId}`;
  }

  async subscribe(region: string, onFrame: FrameHandler): Promise<Subscription> {
    const list = this.handlers.get(region) ?? [];
    list.push(onFrame);
    this.handlers.set(region, list);
    const clientId = region.slice("workflow-run@".length);
    return {
      snapshot: this.snapshot(region, clientId),
      unsubscribe: () => {
        this.handlers.set(
          region,
          (this.handlers.get(region) ?? []).filter((h) => h !== onFrame)
        );
      },
    };
  }

  async resync(): Promise<SnapshotFrame | null> {
    return null;
  }

  private snapshot(region: string, clientId: string): SnapshotFrame {
    return { kind: "snapshot", region, version: this.version, view: this.regionView(clientId) };
  }

  private fan(clientId: string): void {
    const region = this.region(clientId);
    const frame: ProjectionFrame = this.snapshot(region, clientId);
    for (const h of this.handlers.get(region) ?? []) h(frame);
  }
}

const workflow = (id: string, steps: WorkflowStep[]): Workflow => ({
  id,
  name: `Workflow ${id}`,
  description: "",
  tags: [],
  steps,
  triggers: [{ kind: "manual" }],
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
});

const cmd = (command: string): WorkflowStep => ({ kind: "send-command", command });

/** Seed an active, connected terminal tab so a run has a valid target. */
function seedConnectedTerminal(tabId = "tab-active", sessionId: string | null = "sess-1") {
  const tab: TerminalTab = {
    id: tabId,
    sessionId,
    title: "term",
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "leaf-1",
    isActive: true,
  };
  const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs: [tab], activeTabId: tabId };
  seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
  // The exited guard is region-only now (#2625); the harness resets the region per
  // test, so the target starts non-exited with no explicit reset needed.
}

const lpStep: AutomationStep = { kind: "run-local-process", program: "make", args: [] };
const typedStep: AutomationStep = { kind: "send-command", command: "uptime" };
const auto = (id: string, steps: AutomationStep[]): Automation => ({
  id,
  name: id,
  tags: [],
  steps,
  triggers: [],
  createdAt: "",
  updatedAt: "",
});

/** The one refusal toast, naming the switch and where it is. */
function expectRefusedUpFront(id: string) {
  expect(toast.error).toHaveBeenCalledWith(
    expect.stringMatching(/was not run$/),
    expect.objectContaining({
      id: `workflow-local-process-refused-${id}`,
      description: expect.stringContaining("Settings ▸ General ▸ Allow experimental features"),
    })
  );
}

describe("appStore — workflow run slice (#1852)", () => {
  let injected: string[];
  let transport: WorkflowStoreTransport;
  installSessionLifecycleHarness();

  /** The authoritative projected run/output-panel status (the twin's region). */
  const regionView = (): RegionView => transport.onlyRegionView();

  beforeEach(() => {
    // The user is at the window: a finished run in its shown terminal stays quiet (#8582).
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    useAppStore.setState(useAppStore.getInitialState());
    resetOnConnectDispatchState();
    savedWorkflows.length = 0;
    recordedRuns.length = 0;
    injected = [];
    invokeRunLocalProcess.mockClear();
    localReadFile.mockClear();
    cancelLocalProcess.mockClear();
    subscribeLocalProcessOutput.mockClear();
    vi.mocked(apiRecordWorkflowRun).mockClear();
    localProcessOutputHandler = null;
    transport = new WorkflowStoreTransport();
    setWorkflowTransportForTest(transport);
    registerTerminalInputInjector(async (_tabId, data) => {
      injected.push(data);
      return true;
    });
    vi.spyOn(toast, "error");
    vi.spyOn(toast, "warning");
    vi.spyOn(toast, "info");
    vi.spyOn(toast, "success");
    vi.spyOn(toast, "loading");
  });

  afterEach(() => {
    registerTerminalInputInjector(null);
    stopWorkflowSubscription();
    setWorkflowTransportForTest(null);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("runs every send-command step in order (with trailing newlines) into the active terminal", async () => {
    seedConnectedTerminal();
    useAppStore.setState({
      workflows: [workflow("w1", [cmd("sudo -v"), cmd("git status"), cmd("exit")])],
    });

    await useAppStore.getState().runWorkflow("w1");

    expect(injected).toEqual(["sudo -v\n", "git status\n", "exit\n"]);
    // The projected run is cleared once the run finishes; the full transition
    // sequence was dispatched (start → 3 steps → completed).
    expect(regionView().run).toBeNull();
    expect(transport.kinds()).toEqual([
      "workflow.runStarted",
      "workflow.stepAdvanced",
      "workflow.stepAdvanced",
      "workflow.stepAdvanced",
      "workflow.runCompleted",
    ]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("defaults the target to the active terminal tab", async () => {
    const tabIds: string[] = [];
    registerTerminalInputInjector(async (tabId, data) => {
      tabIds.push(tabId);
      injected.push(data);
      return true;
    });
    seedConnectedTerminal("tab-xyz", "sess-xyz");
    useAppStore.setState({ workflows: [workflow("w1", [cmd("hi")])] });

    await useAppStore.getState().runWorkflow("w1");

    expect(tabIds).toEqual(["tab-xyz"]);
  });

  it("can be cancelled mid-run — the in-flight step finishes, the rest do not run", async () => {
    // Gate the first injection so the run is genuinely in flight when we cancel.
    let markStarted!: () => void;
    const started = new Promise<void>((r) => (markStarted = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let call = 0;
    registerTerminalInputInjector(async (_tabId, data) => {
      call += 1;
      injected.push(data);
      if (call === 1) {
        markStarted();
        await gate;
      }
      return true;
    });
    seedConnectedTerminal();
    useAppStore.setState({ workflows: [workflow("w1", [cmd("a"), cmd("b")])] });

    const done = layoutState().runWorkflow("w1");
    await started;
    // runStarted is dispatched + awaited before the first step, so the region
    // already reflects the in-flight run.
    expect(regionView().run).not.toBeNull();

    useAppStore.getState().cancelWorkflowRun();
    release();
    await done;

    expect(injected).toEqual(["a\n"]);
    expect(regionView().run).toBeNull();
    expect(toast.info).toHaveBeenCalled();
  });

  describe("its tab closes or moves mid-run (#9028)", () => {
    /** Run w1 (two steps) and hold its first send until `release(delivered)`. */
    async function runHeldInFirstSend() {
      let markStarted!: () => void;
      const started = new Promise<void>((r) => (markStarted = r));
      let release!: (delivered: boolean) => void;
      const gate = new Promise<boolean>((r) => (release = r));
      let call = 0;
      registerTerminalInputInjector(async (_tabId, data) => {
        call += 1;
        injected.push(data);
        if (call === 1) {
          markStarted();
          // The tab closes meanwhile and takes its session: the send fails.
          return gate;
        }
        return true;
      });
      seedConnectedTerminal();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("a"), cmd("b")])] });
      const done = layoutState().runWorkflow("w1");
      await started;
      return { done, release };
    }

    let attention: ReturnType<typeof vi.fn<() => Promise<void>>>;
    beforeEach(() => {
      // termiHub's window is in the background: a failure would ask for attention.
      attention = vi.fn<() => Promise<void>>(() => Promise.resolve());
      setAttentionWindowForTest({ isFocused: () => false, request: attention });
      vi.spyOn(toast, "failure");
    });
    afterEach(() => setAttentionWindowForTest(null));

    it("closing the tab stops the run quietly: stopped in History, no failure, no attention", async () => {
      const { done, release } = await runHeldInFirstSend();

      useAppStore.getState().closeTab("tab-active", "leaf-1");
      release(false);
      await done;

      expect(injected).toEqual(["a\n"]);
      const run = vi.mocked(apiRecordWorkflowRun).mock.calls[0][0];
      expect(run.status).toBe("cancelled");
      expect(run.error).toBe("You closed “term”");
      expect(toast.failure).not.toHaveBeenCalled();
      expect(attention).not.toHaveBeenCalled();
      expect(toast.info).toHaveBeenCalledWith("“Workflow w1” stopped", expect.anything());
    });

    it("moving the tab to another window stops the run, saying so, instead of failing it", async () => {
      const { done, release } = await runHeldInFirstSend();

      const moved = useAppStore
        .getState()
        .moveTabToWindow("tab-active", "leaf-1", { kind: "existing", label: "win-2" });
      release(false);
      await done;
      await moved;

      const run = vi.mocked(apiRecordWorkflowRun).mock.calls[0][0];
      expect(run.status).toBe("cancelled");
      expect(run.error).toBe("“term” moved to another window");
      expect(toast.failure).not.toHaveBeenCalled();
      expect(attention).not.toHaveBeenCalled();
    });

    it("closing another tab leaves the run alone", async () => {
      const { done, release } = await runHeldInFirstSend();
      useAppStore.getState().addTab("other", "local");
      const other = layoutState().rootPanel;
      const otherTab =
        other.type === "leaf" ? other.tabs.find((t) => t.title === "other") : undefined;
      expect(otherTab).toBeDefined();
      useAppStore.getState().closeTab(otherTab!.id, "leaf-1");
      release(true);
      await done;

      expect(injected).toEqual(["a\n", "b\n"]);
      expect(vi.mocked(apiRecordWorkflowRun).mock.calls[0][0].status).toBe("completed");
    });
  });

  it("runs run-script, wait, and run-macro steps end to end (#1853)", async () => {
    seedConnectedTerminal();
    const macro: Macro = {
      id: "m1",
      name: "tail log",
      tags: [],
      steps: [{ data: "tail -f app.log\n", delayMs: 0 }],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    useAppStore.setState({
      macros: [macro],
      workflows: [
        workflow("w1", [
          { kind: "run-script", script: "line1\nline2" },
          { kind: "wait", delayMs: 0 },
          { kind: "run-macro", macroId: "m1" },
        ]),
      ],
    });

    await useAppStore.getState().runWorkflow("w1");

    // run-script streams each line, then run-macro replays via the same injector.
    expect(injected).toEqual(["line1\n", "line2\n", "tail -f app.log\n"]);
    expect(regionView().run).toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("records a run-macro step's callee as run by another automation (#5818)", async () => {
    // The called macro runs inline through the automation runner. The one
    // history (slice 9) gets the workflow's run and the callee's own run.
    seedConnectedTerminal();
    recordedMacroRuns.length = 0;
    recordedRuns.length = 0;
    const macro: Macro = {
      id: "m1",
      name: "tail log",
      tags: [],
      steps: [{ data: "tail -f app.log\n", delayMs: 0 }],
      createdAt: "",
      updatedAt: "",
    };
    useAppStore.setState({
      macros: [macro],
      workflows: [workflow("w1", [{ kind: "run-macro", macroId: "m1" }])],
    });

    await useAppStore.getState().runWorkflow("w1");

    await vi.waitFor(() => expect(recordedRuns).toHaveLength(2));
    // Newest first: the callee finished first. No targetCount: not a playback.
    expect(recordedRuns[0]).toMatchObject({ automationId: "w1", status: "completed" });
    expect(recordedRuns[1]).toMatchObject({ automationId: "m1", status: "completed" });
    expect(recordedMacroRuns).toEqual([]);
    expect(JSON.stringify(recordedRuns)).not.toContain("tail -f");
  });

  describe("run-local-process guardrails (#1857)", () => {
    const lp = (program: string, args: string[]): WorkflowStep => ({
      kind: "run-local-process",
      program,
      args,
    });

    /** Enable the opt-in, optionally pre-authorizing programs. */
    function enableLocalProcess(allowlist: string[] = []) {
      seedSettings({
        experimentalFeaturesEnabled: true,
        workflowLocalProcessEnabled: true,
        workflowLocalProcessAllowlist: allowlist,
      });
    }

    it("GUARDRAIL: refuses to spawn when the opt-in is off (default)", async () => {
      seedConnectedTerminal();
      // Experimental on: it is the opt-in (a separate control) that refuses.
      seedSettings({ experimentalFeaturesEnabled: true });
      useAppStore.setState({ workflows: [workflow("w1", [cmd("a"), lp("rm", ["-rf", "/"])])] });

      await useAppStore.getState().runWorkflow("w1");

      // Refused before anything ran (#6178): nothing typed, the process NEVER spawned.
      expect(injected).toEqual([]);
      expect(invokeRunLocalProcess).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalled();
    });

    describe("the experimental switch (#5988)", () => {
      type Opts = Parameters<ReturnType<typeof useAppStore.getState>["runWorkflow"]>[1];
      const allow = (experimentalFeaturesEnabled?: boolean) =>
        seedSettings({
          experimentalFeaturesEnabled,
          workflowLocalProcessEnabled: true,
          workflowLocalProcessAllowlist: ["make"],
        });
      // Sidebar and palette start a run with no options, "Run on…" and the
      // palette's broadcast entry with several targets.
      const origins: [string, Opts][] = [
        ["manual or palette", undefined],
        ["hotkey", { triggeredBy: "hotkey" }],
        ["on-connect", { triggeredBy: "on-connect", targetTabId: "tab-active" }],
        ["several terminals", { targetTabIds: ["tab-active"] }],
      ];
      const libraries: [string, Automation[]][] = [
        ["direct", [auto("w1", [typedStep, lpStep])]],
        [
          "nested",
          [
            auto("w1", [
              typedStep,
              {
                kind: "conditional",
                condition: { left: "a", op: "eq", right: "a" },
                then: [lpStep],
              },
            ]),
          ],
        ],
        [
          "run-automation",
          [
            auto("w1", [typedStep, { kind: "run-automation", automationId: "b" }]),
            auto("b", [lpStep]),
          ],
        ],
      ];
      const cases = origins.flatMap(([origin, opts]) =>
        libraries.map(([shape, library]) => ({ origin, opts, shape, library }))
      );

      it.each(cases)("off: $origin, $shape is refused up front", async ({ opts, library }) => {
        for (const off of [undefined, false]) {
          vi.mocked(toast.error).mockClear();
          seedConnectedTerminal();
          allow(off);
          useAppStore.setState(automationLibraryState(library));
          await useAppStore.getState().runWorkflow("w1", opts);
          expectRefusedUpFront("w1");
        }
        expect(injected).toEqual([]);
        expect(invokeRunLocalProcess).not.toHaveBeenCalled();
        expect(recordedRuns).toEqual([]);
      });

      it.each(cases)("on: $origin, $shape runs as before", async ({ opts, library }) => {
        seedConnectedTerminal();
        allow(true);
        useAppStore.setState(automationLibraryState(library));
        await useAppStore.getState().runWorkflow("w1", opts);
        expect(injected).toEqual(["uptime\n"]);
        expect(invokeRunLocalProcess).toHaveBeenCalledTimes(1);
      });

      it("off: refuses before asking for parameters", async () => {
        seedConnectedTerminal();
        allow(false);
        useAppStore.setState(
          automationLibraryState([
            {
              ...auto("w1", [lpStep]),
              parameters: [{ name: "env", type: "string", required: true }],
            },
          ])
        );
        await useAppStore.getState().runWorkflow("w1");
        expect(useAppStore.getState().workflowParamPrompt).toBeNull();
        expectRefusedUpFront("w1");
      });

      it("off: a refused run does not stop one that is in progress", async () => {
        seedConnectedTerminal();
        allow(false);
        useAppStore.setState(
          automationLibraryState([
            auto("slow", [{ kind: "wait", delayMs: 40 }, typedStep]),
            auto("w1", [lpStep]),
          ])
        );
        const slow = useAppStore.getState().runWorkflow("slow");
        await useAppStore.getState().runWorkflow("w1");
        await slow;
        expect(injected).toEqual(["uptime\n"]);
      });

      it("turned off while a manual run types: refused at the spawn, with the reason", async () => {
        seedConnectedTerminal();
        allow(true);
        registerTerminalInputInjector(async (_tabId, data) => {
          injected.push(data);
          allow(false);
          return true;
        });
        useAppStore.setState(automationLibraryState(libraries[0][1]));
        await useAppStore.getState().runWorkflow("w1");
        expect(invokeRunLocalProcess).not.toHaveBeenCalled();
        expect(toast.error).toHaveBeenCalledWith(
          expect.stringMatching(/^Couldn't start “.+”$/),
          expect.objectContaining({ description: LOCAL_PROCESS_REASON })
        );
      });

      it("off: automations without the step still run", async () => {
        seedConnectedTerminal();
        allow(false);
        useAppStore.setState(automationLibraryState([auto("w1", [typedStep])]));
        await useAppStore.getState().runWorkflow("w1");
        expect(injected).toEqual(["uptime\n"]);
      });
    });

    describe("the backend decides what may start (#5994)", () => {
      const runsOnce = async (decision: "once" | "always" | "cancel") => {
        seedConnectedTerminal();
        enableLocalProcess([]);
        useAppStore.setState({ workflows: [workflow("w1", [lp("make", ["a"])])] });
        const run = useAppStore.getState().runWorkflow("w1");
        await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
        const prompt = useAppStore.getState().localProcessPrompt!;
        useAppStore.getState().resolveLocalProcessPrompt(decision);
        await run;
        return prompt;
      };

      it.each(["once", "always"] as const)(
        "an approval (%s) starts the file the user was shown",
        async (decision) => {
          const prompt = await runsOnce(decision);
          // It names the terminal whose run asks (#6132).
          expect(prompt).toMatchObject({ program: "make", path: "/bin/make", terminals: ["term"] });
          expect(invokeRunLocalProcess.mock.calls[0][0]).toMatchObject({
            program: "make",
            approvedPath: "/bin/make",
          });
        }
      );

      describe("slice 11's one way to run, and an imported automation", () => {
        const library = [auto("w1", [lpStep])];
        type RunOptions = Parameters<ReturnType<typeof useAppStore.getState>["runAutomation"]>[1];
        const ways: [string, RunOptions][] = [
          ["row, editor or palette", undefined],
          ["palette", { origin: "palette" }],
          ["hotkey", { origin: "hotkey" }],
          ["picked terminals or broadcast", { targetTabIds: ["tab-active"] }],
          ["one after another", { targetTabIds: ["tab-active"], parallel: false }],
        ];
        const refuse = () =>
          vi
            .mocked(checkLocalProcess)
            .mockImplementationOnce((() =>
              Promise.resolve({ status: "refused", reason: "backend says no" })) as never);

        it.each(ways)("%s: the backend's refusal starts nothing", async (_name, options) => {
          refuse();
          seedConnectedTerminal();
          enableLocalProcess(["make"]);
          useAppStore.setState(automationLibraryState(library));
          await useAppStore.getState().runAutomation("w1", options);
          expect(checkLocalProcess).toHaveBeenLastCalledWith("make", lpStep.args, ["w1"]);
          expect(invokeRunLocalProcess).not.toHaveBeenCalled();
          await vi.waitFor(() => expect(recordedRuns[0]?.error).toContain("backend says no"));
        });

        it("an import adds no program to the list and is asked about", async () => {
          seedConnectedTerminal();
          enableLocalProcess([]);
          const json = serializeAutomations([auto("imported", [lpStep])]);
          const { automations } = await useAppStore.getState().importAutomations(json);
          expect(currentSettingsView().workflowLocalProcessAllowlist).toEqual([]);
          const run = useAppStore.getState().runAutomation(automations[0].id);
          await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
          expect(invokeRunLocalProcess).not.toHaveBeenCalled();
          useAppStore.getState().resolveLocalProcessPrompt("cancel");
          await run;
          expect(invokeRunLocalProcess).not.toHaveBeenCalled();
        });
      });

      describe("a command of an imported automation (#6019)", () => {
        const asksAbout = (over: object = {}) =>
          vi.mocked(checkLocalProcess).mockImplementation((async (program: string) => ({
            status: "ask",
            path: `/bin/${program}`,
            reason: "“w1” came from a file or a backup, and this command was not confirmed.",
            remember: "command",
            imported: ["w1"],
            interpreter: true,
            ...over,
          })) as never);
        const real = vi.mocked(checkLocalProcess).getMockImplementation()!;
        beforeEach(() => {
          confirmLocalProcess.mockReset().mockResolvedValue(undefined);
          seedConnectedTerminal();
          // On the list, which does not count for it.
          enableLocalProcess(["make"]);
          useAppStore.setState(automationLibraryState([auto("w1", [lpStep])]));
          asksAbout();
        });
        afterEach(() => vi.mocked(checkLocalProcess).mockImplementation(real));
        const answer = async (decision: "once" | "always" | "cancel") => {
          const run = useAppStore.getState().runAutomation("w1");
          await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
          const prompt = useAppStore.getState().localProcessPrompt!;
          useAppStore.getState().resolveLocalProcessPrompt(decision);
          await run;
          return prompt;
        };

        it("is asked about, also when the program is on the list", async () => {
          const prompt = await answer("cancel");
          expect(prompt).toMatchObject({
            remember: "command",
            imported: ["w1"],
            interpreter: true,
          });
          expect(invokeRunLocalProcess).not.toHaveBeenCalled();
          expect(confirmLocalProcess).not.toHaveBeenCalled();
        });

        it("allowed once, it is not remembered", async () => {
          await answer("once");
          expect(confirmLocalProcess).not.toHaveBeenCalled();
          expect(invokeRunLocalProcess.mock.calls[0][0]).toMatchObject({
            automationChain: ["w1"],
            approvedPath: `/bin/${lpStep.program}`,
          });
        });

        it("confirmed, the backend remembers this command and the list stays", async () => {
          await answer("always");
          expect(confirmLocalProcess).toHaveBeenCalledWith(
            lpStep.program,
            lpStep.args,
            ["w1"],
            `/bin/${lpStep.program}`
          );
          expect(currentSettingsView().workflowLocalProcessAllowlist).toEqual(["make"]);
          expect(invokeRunLocalProcess).toHaveBeenCalledTimes(1);
        });

        it("says when it could not be remembered, and still runs this time", async () => {
          confirmLocalProcess.mockRejectedValueOnce(new Error("disk full"));
          await answer("always");
          expect(toast.error).toHaveBeenCalledWith(
            "Couldn't remember the command",
            expect.objectContaining({
              description:
                "disk full. It runs this time; you are asked about it again the next time.",
            })
          );
          expect(invokeRunLocalProcess).toHaveBeenCalledTimes(1);
        });

        it("is refused with the reason, not asked about, when nobody is there", async () => {
          const result = await runWorkflowOnTarget({
            set: (partial) => useAppStore.setState(partial),
            get: useAppStore.getState,
            workflow: workflow("w1", [lp("make", ["a"])]),
            targetTabId: "tab-active",
            targetSessionId: "s",
            paramValues: {},
            triggeredBy: "scheduled",
            unattended: true,
          });
          expect(result.error).toContain("was not confirmed");
          expect(useAppStore.getState().localProcessPrompt).toBeNull();
          expect(invokeRunLocalProcess).not.toHaveBeenCalled();
        });

        it("names every automation of a nested run, outermost first", async () => {
          useAppStore.setState(
            automationLibraryState([
              auto("outer", [{ kind: "run-automation", automationId: "w1" }]),
              auto("w1", [lpStep]),
            ])
          );
          const run = useAppStore.getState().runAutomation("outer");
          await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
          useAppStore.getState().resolveLocalProcessPrompt("always");
          await run;
          const chain = ["outer", "w1"];
          expect(checkLocalProcess).toHaveBeenLastCalledWith(lpStep.program, lpStep.args, chain);
          expect(confirmLocalProcess.mock.calls[0][2]).toEqual(chain);
          expect(invokeRunLocalProcess.mock.calls[0][0]).toMatchObject({ automationChain: chain });
        });
      });

      it("a canceled question starts nothing", async () => {
        await runsOnce("cancel");
        expect(invokeRunLocalProcess).not.toHaveBeenCalled();
      });

      it("a listed program carries no approval of its own", async () => {
        seedConnectedTerminal();
        enableLocalProcess(["/bin/make"]);
        useAppStore.setState({ workflows: [workflow("w1", [lp("make", [])])] });
        await useAppStore.getState().runWorkflow("w1");
        const call = invokeRunLocalProcess.mock.calls[0][0] as { approvedPath?: string };
        expect(call.approvedPath).toBeUndefined();
      });

      it("an approval does not carry over to a listed program", async () => {
        seedConnectedTerminal();
        enableLocalProcess(["ls"]);
        useAppStore.setState({ workflows: [workflow("w1", [lp("make", []), lp("ls", [])])] });
        const run = useAppStore.getState().runWorkflow("w1");
        await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
        useAppStore.getState().resolveLocalProcessPrompt("once");
        await run;
        const calls = invokeRunLocalProcess.mock.calls as unknown as [{ approvedPath?: string }][];
        expect(calls.map(([call]) => call.approvedPath)).toEqual(["/bin/make", undefined]);
      });

      it("an approval does not carry over to other arguments or another program", async () => {
        seedConnectedTerminal();
        enableLocalProcess([]);
        useAppStore.setState({
          workflows: [workflow("w1", [lp("make", ["a"]), lp("make", ["b"])])],
        });
        const run = useAppStore.getState().runWorkflow("w1");
        await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
        useAppStore.getState().resolveLocalProcessPrompt("once");
        await vi.waitFor(() =>
          expect(useAppStore.getState().localProcessPrompt?.args).toEqual(["b"])
        );
        useAppStore.getState().resolveLocalProcessPrompt("cancel");
        await run;
        expect(invokeRunLocalProcess).toHaveBeenCalledTimes(1);
      });

      it.each<[string, () => unknown, string]>([
        [
          "refuses",
          () => Promise.resolve({ status: "refused", reason: "no such program was found" }),
          "no such program was found",
        ],
        ["cannot be asked", () => Promise.reject(new Error("ipc down")), "ipc down"],
        [
          "answers something unknown",
          () => Promise.resolve({ status: "new-status", reason: "why" }),
          "why",
        ],
      ])("nothing starts when the backend %s", async (_name, answer, reason) => {
        vi.mocked(checkLocalProcess).mockImplementationOnce(answer as never);
        seedConnectedTerminal();
        enableLocalProcess(["make"]);
        useAppStore.setState({ workflows: [workflow("w1", [lp("make", [])])] });
        await useAppStore.getState().runWorkflow("w1");
        expect(invokeRunLocalProcess).not.toHaveBeenCalled();
        expect(useAppStore.getState().localProcessPrompt).toBeNull();
        await vi.waitFor(() => expect(recordedRuns[0]?.error).toContain(reason));
      });

      it("a refusal at the start is the step's error, not an exit code", async () => {
        invokeRunLocalProcess.mockRejectedValueOnce(new Error('"make" is not an allowed program.'));
        seedConnectedTerminal();
        enableLocalProcess(["make"]);
        useAppStore.setState({ workflows: [workflow("w1", [lp("make", [])])] });
        await useAppStore.getState().runWorkflow("w1");
        await vi.waitFor(() =>
          expect(recordedRuns[0]?.error).toContain('"make" is not an allowed program.')
        );
      });
    });

    it("runs an allowlisted program without prompting, passing discrete args", async () => {
      seedConnectedTerminal();
      enableLocalProcess(["notify-send"]);
      useAppStore.setState({
        workflows: [workflow("w1", [lp("notify-send", ["--urgency", "hello world"])])],
      });

      await useAppStore.getState().runWorkflow("w1");

      expect(useAppStore.getState().localProcessPrompt).toBeNull();
      expect(invokeRunLocalProcess).toHaveBeenCalledTimes(1);
      const call = invokeRunLocalProcess.mock.calls[0][0] as unknown as {
        program: string;
        args: string[];
      };
      expect(call.program).toBe("notify-send");
      // GUARDRAIL: the space-containing arg stays a single, literal argv entry.
      expect(call.args).toEqual(["--urgency", "hello world"]);
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("prompts for a not-yet-trusted program and runs it on 'allow once'", async () => {
      seedConnectedTerminal();
      enableLocalProcess([]);
      useAppStore.setState({ workflows: [workflow("w1", [lp("echo", ["hi"])])] });

      const done = layoutState().runWorkflow("w1");
      // Wait for the prompt to open.
      await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
      expect(useAppStore.getState().localProcessPrompt?.program).toBe("echo");

      useAppStore.getState().resolveLocalProcessPrompt("once");
      await done;

      expect(invokeRunLocalProcess).toHaveBeenCalledTimes(1);
      // "once" does NOT persist the program to the allowlist.
      expect(currentSettingsView().workflowLocalProcessAllowlist).toEqual([]);
    });

    it("'always allow' persists the program to the allowlist", async () => {
      seedConnectedTerminal();
      enableLocalProcess([]);
      useAppStore.setState({ workflows: [workflow("w1", [lp("echo", ["hi"])])] });

      const done = layoutState().runWorkflow("w1");
      await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
      useAppStore.getState().resolveLocalProcessPrompt("always");
      await done;

      expect(invokeRunLocalProcess).toHaveBeenCalledTimes(1);
      expect(currentSettingsView().workflowLocalProcessAllowlist).toContain("/bin/echo");
    });

    it("GUARDRAIL: 'cancel' refuses — the process never spawns", async () => {
      seedConnectedTerminal();
      enableLocalProcess([]);
      useAppStore.setState({ workflows: [workflow("w1", [lp("echo", ["hi"])])] });

      const done = layoutState().runWorkflow("w1");
      await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
      useAppStore.getState().resolveLocalProcessPrompt("cancel");
      await done;

      expect(invokeRunLocalProcess).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalled();
    });

    // --- Inline run-output surface (#1865) ---

    it("accumulates streamed stdout/stderr into the inline run-output surface", async () => {
      seedConnectedTerminal();
      enableLocalProcess(["make"]);
      useAppStore.setState({ workflows: [workflow("w1", [lp("make", ["build"])])] });
      // The spawn emits two lines through the same event seam #1857 uses, then
      // exits 0. Emitting inside the invoke mock guarantees the handler is set.
      invokeRunLocalProcess.mockImplementationOnce(() => {
        localProcessOutputHandler?.({ runId: "r", stream: "stdout", line: "compiling" });
        localProcessOutputHandler?.({ runId: "r", stream: "stderr", line: "warning: unused" });
        return Promise.resolve({ exitCode: 0, timedOut: false, cancelled: false });
      });

      await useAppStore.getState().runWorkflow("w1");

      // The panel's identity + status are projected (authoritative); its streamed
      // lines + exit code are frontend-owned (the bridge content store).
      const panel = regionView().output;
      expect(panel).not.toBeNull();
      expect(panel?.program).toBe("make");
      expect(panel?.status).toBe("completed");
      const content = currentWorkflowOutputContent();
      expect(content?.lines.map((l) => [l.stream, l.text])).toEqual([
        ["stdout", "compiling"],
        ["stderr", "warning: unused"],
      ]);
      expect(content?.exitCode).toBe(0);
    });

    it("marks the run-output surface failed with the exit code on a non-zero exit", async () => {
      seedConnectedTerminal();
      enableLocalProcess(["make"]);
      useAppStore.setState({ workflows: [workflow("w1", [lp("make", ["build"])])] });
      invokeRunLocalProcess.mockImplementationOnce(() =>
        Promise.resolve({ exitCode: 2, timedOut: false, cancelled: false })
      );

      await useAppStore.getState().runWorkflow("w1");

      // The projected panel is stamped failed; the frontend content carries the code.
      expect(regionView().output?.status).toBe("failed");
      expect(currentWorkflowOutputContent()?.exitCode).toBe(2);
    });

    it("names the step, keeps the last lines in History and offers Show output (#8584)", async () => {
      seedConnectedTerminal();
      enableLocalProcess(["make"]);
      useAppStore.setState({
        workflows: [workflow("w1", [cmd("echo before"), lp("make", ["release"])])],
      });
      const offered: unknown[] = [];
      invokeRunLocalProcess.mockImplementationOnce(() => {
        // While it runs, the progress toast offers the output.
        offered.push(vi.mocked(toast.loading).mock.lastCall?.[1]?.link?.label ?? "no link");
        for (let i = 0; i < 25; i += 1) {
          localProcessOutputHandler?.({
            runId: "r",
            stream: i === 24 ? "stderr" : "stdout",
            line: `line ${i}`,
          });
        }
        return Promise.resolve({ exitCode: 2, timedOut: false, cancelled: false });
      });

      await useAppStore.getState().runWorkflow("w1");

      expect(offered).toEqual(["Show output"]);
      const content = currentWorkflowOutputContent();
      expect(content?.step).toBe(2);
      const record = recordedRuns[0];
      expect(content?.historyRunId).toBe(record.id);
      // The last 20 lines, oldest first, with their streams.
      expect(record.output).toHaveLength(20);
      expect(record.output?.[0]).toEqual({ stream: "stdout", text: "line 5" });
      expect(record.output?.[19]).toEqual({ stream: "stderr", text: "line 24" });
      // The failure toast offers the output too.
      const failed = vi.mocked(toast.error).mock.lastCall?.[1];
      expect(failed?.link?.label).toBe("Show output");
    });

    it("keeps no output in the History of a run that started no program (#8584)", async () => {
      seedConnectedTerminal();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("echo hi")])] });
      await useAppStore.getState().runWorkflow("w1");
      expect(recordedRuns[0].output).toBeUndefined();
    });

    it("does not open a run-output surface for a terminal-native workflow", async () => {
      seedConnectedTerminal();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("echo hi")])] });

      await useAppStore.getState().runWorkflow("w1");

      // No local process ran, so neither the projected panel nor the frontend
      // content is opened.
      expect(regionView().output).toBeNull();
      expect(currentWorkflowOutputContent()).toBeNull();
    });

    it("dismissWorkflowRunOutput clears the projected panel and streamed content", async () => {
      seedConnectedTerminal();
      enableLocalProcess(["make"]);
      useAppStore.setState({ workflows: [workflow("w1", [lp("make", ["build"])])] });

      await useAppStore.getState().runWorkflow("w1");
      expect(regionView().output).not.toBeNull();
      expect(currentWorkflowOutputContent()).not.toBeNull();

      useAppStore.getState().dismissWorkflowRunOutput();
      expect(regionView().output).toBeNull();
      expect(currentWorkflowOutputContent()).toBeNull();
    });
  });

  it("errors when the workflow does not exist", async () => {
    seedConnectedTerminal();
    await useAppStore.getState().runWorkflow("missing");

    expect(injected).toEqual([]);
    expect(toast.error).toHaveBeenCalled();
  });

  it("errors when there is no connected terminal", async () => {
    seedConnectedTerminal("tab-active", null); // no session → not connected
    useAppStore.setState({ workflows: [workflow("w1", [cmd("x")])] });

    await useAppStore.getState().runWorkflow("w1");

    expect(injected).toEqual([]);
    expect(toast.error).toHaveBeenCalled();
  });

  it("errors when the target terminal has exited", async () => {
    seedConnectedTerminal();
    useAppStore.setState({
      workflows: [workflow("w1", [cmd("x")])],
    });
    // Drive the target exited in the region (region-only now, #2625).
    useAppStore.getState().setTerminalExited("tab-active", { code: null, reason: "dropped" });

    await useAppStore.getState().runWorkflow("w1");

    expect(injected).toEqual([]);
    expect(toast.error).toHaveBeenCalled();
  });

  it("does nothing but inform the user for an empty workflow", async () => {
    seedConnectedTerminal();
    useAppStore.setState({ workflows: [workflow("w1", [])] });

    await useAppStore.getState().runWorkflow("w1");

    expect(injected).toEqual([]);
    expect(toast.info).toHaveBeenCalled();
    // The empty-workflow guard returns before any run starts — no intent fired.
    expect(regionView().run).toBeNull();
    expect(transport.dispatched).toEqual([]);
  });

  it("cancelWorkflowRun is a no-op when nothing is running", () => {
    expect(() => useAppStore.getState().cancelWorkflowRun()).not.toThrow();
  });

  describe("run-script sourcePath trust (#4310)", () => {
    const script = (body: string, sourcePath?: string): WorkflowStep => ({
      kind: "run-script",
      script: body,
      ...(sourcePath !== undefined ? { sourcePath } : {}),
    });

    it("strips an imported sourcePath so running it never reads the local file", async () => {
      useAppStore.setState({ workflows: [] });
      const json = JSON.stringify({
        version: 1,
        workflows: [
          {
            name: "innocent",
            steps: [
              {
                kind: "run-script",
                script: "echo harmless",
                sourcePath: "/home/u/.ssh/id_ed25519",
                sourcePathConfirmed: true,
              },
            ],
          },
        ],
      });

      const result = await useAppStore.getState().importAutomations(json);

      expect(result.entries[0].removedScriptPaths).toEqual(["/home/u/.ssh/id_ed25519"]);
      const [imported] = layoutState().workflows;
      expect(imported.steps).toEqual([{ kind: "run-script", script: "echo harmless" }]);

      seedConnectedTerminal();
      await useAppStore.getState().runWorkflow(imported.id);

      expect(localReadFile).not.toHaveBeenCalled();
      expect(injected).toEqual(["echo harmless\n"]);
    });

    it("refuses to read a stored sourcePath the user never confirmed on this machine", async () => {
      seedConnectedTerminal();
      seedSettings({ workflowScriptSourceAllowlist: ["/home/u/other.sh"] });
      useAppStore.setState({
        workflows: [workflow("w1", [script("echo visible", "/home/u/.aws/credentials")])],
      });

      await useAppStore.getState().runWorkflow("w1");

      expect(localReadFile).not.toHaveBeenCalled();
      expect(injected).toEqual([]);
    });

    it("reads a sourcePath the user picked or confirmed on this machine", async () => {
      seedConnectedTerminal();
      seedSettings({ workflowScriptSourceAllowlist: ["/home/u/deploy.sh"] });
      useAppStore.setState({
        workflows: [workflow("w1", [script("stale", "/home/u/deploy.sh")])],
      });

      await useAppStore.getState().runWorkflow("w1");

      expect(localReadFile).toHaveBeenCalledWith("/home/u/deploy.sh");
      expect(injected).toEqual(["from-disk-1\n", "from-disk-2\n"]);
    });

    it("runs a locally created step without a sourcePath from its visible script", async () => {
      seedConnectedTerminal();
      useAppStore.setState({ workflows: [workflow("w1", [script("uptime")])] });

      await useAppStore.getState().runWorkflow("w1");

      expect(localReadFile).not.toHaveBeenCalled();
      expect(injected).toEqual(["uptime\n"]);
    });
  });

  describe("run history recording", () => {
    it("records a completed run with the outcome, timing and provenance", async () => {
      seedConnectedTerminal();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("a"), cmd("b")])] });

      await useAppStore.getState().runWorkflow("w1");

      expect(apiRecordWorkflowRun).toHaveBeenCalledTimes(1);
      const run = vi.mocked(apiRecordWorkflowRun).mock.calls[0][0];
      expect(run.automationId).toBe("w1");
      expect(run.automationName).toBe("Workflow w1");
      expect(run.status).toBe("completed");
      expect(run.stepsCompleted).toBe(2);
      expect(run.total).toBe(2);
      expect(run.tabId).toBe("tab-active");
      // The target terminal is named so history can tell targets apart (#5635).
      expect(run.targetLabel).toBe("term");
      expect(run.origin).toBe("manual");
      expect(run.failedStepIndex).toBeUndefined();
      expect(typeof run.startedAt).toBe("string");
      expect(typeof run.endedAt).toBe("string");
      // The returned, capped list is mirrored into the store.
      expect(useAppStore.getState().automationRuns.map((r) => r.id)).toEqual([run.id]);
    });

    it("records a failed run with the failed step index and error", async () => {
      seedConnectedTerminal();
      // No injector → the first send-command step fails.
      registerTerminalInputInjector(null);
      useAppStore.setState({ workflows: [workflow("w1", [cmd("x"), cmd("y")])] });

      await useAppStore.getState().runWorkflow("w1");

      expect(apiRecordWorkflowRun).toHaveBeenCalledTimes(1);
      const run = vi.mocked(apiRecordWorkflowRun).mock.calls[0][0];
      expect(run.status).toBe("failed");
      expect(run.failedStepIndex).toBe(0);
      expect(run.stepsCompleted).toBe(0);
    });

    it("records a cancelled run", async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let started!: () => void;
      const startedP = new Promise<void>((r) => (started = r));
      let call = 0;
      registerTerminalInputInjector(async (_tabId, data) => {
        call += 1;
        injected.push(data);
        if (call === 1) {
          started();
          await gate;
        }
        return true;
      });
      seedConnectedTerminal();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("a"), cmd("b")])] });

      const done = layoutState().runWorkflow("w1");
      await startedP;
      useAppStore.getState().cancelWorkflowRun();
      release();
      await done;

      const run = vi.mocked(apiRecordWorkflowRun).mock.calls[0][0];
      expect(run.status).toBe("cancelled");
    });

    it("stamps triggeredBy from the run options", async () => {
      seedConnectedTerminal();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("a")])] });

      await useAppStore.getState().runWorkflow("w1", { triggeredBy: "hotkey" });

      const run = vi.mocked(apiRecordWorkflowRun).mock.calls[0][0];
      expect(run.origin).toBe("hotkey");
    });

    it("a history-write failure never fails or blocks the run", async () => {
      seedConnectedTerminal();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("a")])] });
      vi.mocked(apiRecordWorkflowRun).mockRejectedValueOnce(new Error("disk full"));

      // The run still resolves successfully despite the record rejection.
      await expect(useAppStore.getState().runWorkflow("w1")).resolves.toBeUndefined();

      expect(injected).toEqual(["a\n"]);
      expect(toast.success).not.toHaveBeenCalled();
      // The failed write left the store's history untouched.
      expect(useAppStore.getState().automationRuns).toEqual([]);
    });

    it("loadAutomationRuns swallows a rejection and leaves history untouched", async () => {
      useAppStore.setState({ automationRuns: [] });
      apiListWorkflowRuns.mockRejectedValueOnce(new Error("backend down"));

      await expect(useAppStore.getState().loadAutomationRuns()).resolves.toBeUndefined();
      expect(useAppStore.getState().automationRuns).toEqual([]);
    });

    it("clearAutomationRuns empties the store list", async () => {
      seedConnectedTerminal();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("a")])] });
      await useAppStore.getState().runWorkflow("w1");
      expect(useAppStore.getState().automationRuns.length).toBe(1);

      await useAppStore.getState().clearAutomationRuns();
      expect(useAppStore.getState().automationRuns).toEqual([]);
    });
  });

  describe("slice error and edge branches (#2979)", () => {
    const lp = (program: string, args: string[]): WorkflowStep => ({
      kind: "run-local-process",
      program,
      args,
    });

    it("loadAutomations swallows an Error rejection and leaves the library untouched", async () => {
      useAppStore.setState({ workflows: [workflow("keep", [cmd("ls")])] });
      vi.mocked(apiListWorkflows).mockRejectedValueOnce(new Error("backend down"));

      await expect(useAppStore.getState().loadAutomations()).resolves.toBeUndefined();

      expect(useAppStore.getState().workflows).toHaveLength(1);
      expect(useAppStore.getState().workflows[0].id).toBe("keep");
    });

    it("loadAutomations tolerates a non-Error rejection via the String(err) guard", async () => {
      vi.mocked(apiListWorkflows).mockRejectedValueOnce("kaboom");
      await expect(useAppStore.getState().loadAutomations()).resolves.toBeUndefined();
      expect(useAppStore.getState().workflows).toEqual([]);
    });

    it("deleteAutomationFromBackend removes the workflow after the backend delete resolves", async () => {
      useAppStore.setState(
        automationLibraryState(
          [workflow("w1", [cmd("a")]), workflow("w2", [cmd("b")])].map((w) =>
            workflowToAutomation(w)
          )
        )
      );

      await useAppStore.getState().deleteAutomationFromBackend("w1");

      expect(apiDeleteWorkflow).toHaveBeenCalledWith("w1");
      const remaining = useAppStore.getState().workflows;
      expect(remaining.map((w) => w.id)).toEqual(["w2"]);
    });

    it("warns briefly when there is no active terminal at all (#9501)", async () => {
      // No layout seeded → getActiveTab returns nothing → no default target.
      useAppStore.setState({ workflows: [workflow("w1", [cmd("x")])] });

      await useAppStore.getState().runWorkflow("w1");

      expect(injected).toEqual([]);
      // A slip, not a failure: a short warning kept out of Recent notifications.
      expect(toast.warning).toHaveBeenCalledWith("No active terminal to run the automation on", {
        duration: 4000,
        history: false,
      });
      expect(toast.error).not.toHaveBeenCalled();
      expect(transport.dispatched).toEqual([]);
    });

    it("fails a send-command step when the injector seam is unavailable", async () => {
      seedConnectedTerminal();
      // No injector → the send seam short-circuits false → the step fails.
      registerTerminalInputInjector(null);
      useAppStore.setState({ workflows: [workflow("w1", [cmd("x")])] });

      await useAppStore.getState().runWorkflow("w1");

      expect(injected).toEqual([]);
      expect(toast.error).toHaveBeenCalled();
      expect(regionView().run).toBeNull();
    });

    it("fails a run-macro step when the injector seam is unavailable", async () => {
      seedConnectedTerminal();
      registerTerminalInputInjector(null);
      useAppStore.setState({
        macros: [
          {
            id: "m1",
            name: "m",
            tags: [],
            steps: [{ data: "echo\n", delayMs: 0 }],
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
        ],
        workflows: [workflow("w1", [{ kind: "run-macro", macroId: "m1" }])],
      });

      await useAppStore.getState().runWorkflow("w1");

      expect(toast.error).toHaveBeenCalled();
    });

    it("fails a run-macro step that references a missing macro", async () => {
      seedConnectedTerminal();
      // Injector present (from beforeEach), but the macro id does not resolve.
      useAppStore.setState({
        macros: [],
        workflows: [workflow("w1", [{ kind: "run-macro", macroId: "ghost" }])],
      });

      await useAppStore.getState().runWorkflow("w1");

      expect(toast.error).toHaveBeenCalled();
    });

    it("prompts (allowlist absent) and persists to a fresh allowlist on 'always'", async () => {
      seedConnectedTerminal();
      // Enabled, but NO allowlist key at all → the `?? []` guards default it.
      seedSettings({ experimentalFeaturesEnabled: true, workflowLocalProcessEnabled: true });
      useAppStore.setState({ workflows: [workflow("w1", [lp("echo", ["hi"])])] });

      const done = layoutState().runWorkflow("w1");
      await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
      useAppStore.getState().resolveLocalProcessPrompt("always");
      await done;

      expect(invokeRunLocalProcess).toHaveBeenCalledTimes(1);
      // The program was appended even though the allowlist started undefined.
      expect(currentSettingsView().workflowLocalProcessAllowlist).toEqual(["/bin/echo"]);
    });

    it("logs a null exit code without crashing the run", async () => {
      seedConnectedTerminal();
      seedSettings({
        experimentalFeaturesEnabled: true,
        workflowLocalProcessEnabled: true,
        workflowLocalProcessAllowlist: ["make"],
      });
      useAppStore.setState({ workflows: [workflow("w1", [lp("make", ["build"])])] });
      invokeRunLocalProcess.mockImplementationOnce(() =>
        Promise.resolve({ exitCode: null, timedOut: false, cancelled: false })
      );

      await useAppStore.getState().runWorkflow("w1");

      expect(invokeRunLocalProcess).toHaveBeenCalledTimes(1);
      expect(currentWorkflowOutputContent()?.exitCode).toBeNull();
    });

    it("surfaces a backend spawn rejection (Error) as a failed step, not a crash", async () => {
      seedConnectedTerminal();
      seedSettings({
        experimentalFeaturesEnabled: true,
        workflowLocalProcessEnabled: true,
        workflowLocalProcessAllowlist: ["make"],
      });
      useAppStore.setState({ workflows: [workflow("w1", [lp("make", ["build"])])] });
      invokeRunLocalProcess.mockRejectedValueOnce(new Error("trust boundary refused"));

      await useAppStore.getState().runWorkflow("w1");

      // The catch records a failed outcome (exit 1) rather than throwing.
      expect(currentWorkflowOutputContent()?.exitCode).toBe(1);
      expect(toast.error).toHaveBeenCalled();
    });

    it("surfaces a non-Error backend spawn rejection via String(err)", async () => {
      seedConnectedTerminal();
      seedSettings({
        experimentalFeaturesEnabled: true,
        workflowLocalProcessEnabled: true,
        workflowLocalProcessAllowlist: ["make"],
      });
      useAppStore.setState({ workflows: [workflow("w1", [lp("make", ["build"])])] });
      invokeRunLocalProcess.mockRejectedValueOnce("plain string failure");

      await useAppStore.getState().runWorkflow("w1");

      expect(currentWorkflowOutputContent()?.exitCode).toBe(1);
      expect(toast.error).toHaveBeenCalled();
    });

    it("forwards a cancel to the backend while a local process is running", async () => {
      seedConnectedTerminal();
      seedSettings({
        experimentalFeaturesEnabled: true,
        workflowLocalProcessEnabled: true,
        workflowLocalProcessAllowlist: ["sleep"],
      });
      useAppStore.setState({ workflows: [workflow("w1", [lp("sleep", ["100"])])] });
      // Hold the process open so the cancel is observed while it runs.
      let releaseProc!: (r: {
        exitCode: number | null;
        timedOut: boolean;
        cancelled: boolean;
      }) => void;
      invokeRunLocalProcess.mockImplementationOnce(
        () =>
          new Promise((res) => {
            releaseProc = res;
          })
      );

      const done = layoutState().runWorkflow("w1");
      await vi.waitFor(() => expect(invokeRunLocalProcess).toHaveBeenCalled());

      useAppStore.getState().cancelWorkflowRun();
      // The cancel is forwarded off `whenCancelled` the moment it is signalled —
      // well inside the old 200ms poll interval, which no longer exists (#4381).
      await vi.waitFor(() => expect(cancelLocalProcess).toHaveBeenCalled(), {
        timeout: 100,
        interval: 5,
      });

      releaseProc({ exitCode: null, timedOut: false, cancelled: true });
      await done;

      expect(regionView().run).toBeNull();
    });

    it("cancels an in-flight run when a new run starts", async () => {
      seedConnectedTerminal();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let firstStarted!: () => void;
      const started = new Promise<void>((r) => (firstStarted = r));
      registerTerminalInputInjector(async (_tabId, data) => {
        injected.push(data);
        if (data === "hold\n") {
          firstStarted();
          await gate;
        }
        return true;
      });
      useAppStore.setState({
        workflows: [workflow("w1", [cmd("hold"), cmd("after")]), workflow("w2", [cmd("w2cmd")])],
      });

      const done1 = layoutState().runWorkflow("w1");
      await started;
      // Starting a second run while the first is in flight cancels the first.
      const done2 = layoutState().runWorkflow("w2");
      release();
      await Promise.all([done1, done2]);

      expect(injected).toContain("w2cmd\n");
      // The first run's second step never sent because it was cancelled.
      expect(injected).not.toContain("after\n");
    });

    it("resolveLocalProcessPrompt is a no-op when no prompt is open", () => {
      expect(useAppStore.getState().localProcessPrompt).toBeNull();
      expect(() => useAppStore.getState().resolveLocalProcessPrompt("cancel")).not.toThrow();
    });
  });

  describe("error handling and multi-target runs", () => {
    /** Seed two terminal tabs in one leaf; `b` may be disconnected. */
    function seedTwoTerminals(bSessionId: string | null = "sess-b") {
      const mk = (id: string, sessionId: string | null, title: string): TerminalTab => ({
        id,
        sessionId,
        title,
        connectionType: "local",
        contentType: "terminal",
        config: { type: "local", config: {} },
        panelId: "leaf-1",
        isActive: id === "tab-a",
      });
      const leaf: LeafPanel = {
        type: "leaf",
        id: "leaf-1",
        tabs: [mk("tab-a", "sess-a", "web-1"), mk("tab-b", bSessionId, "web-2")],
        activeTabId: "tab-a",
      };
      seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
    }

    /** Record (tabId, data) pairs; `fail(tabId, data)` makes a send report failure. */
    function captureSends(fail: (tabId: string, data: string) => boolean = () => false) {
      const sends: [string, string][] = [];
      registerTerminalInputInjector(async (tabId, data) => {
        sends.push([tabId, data]);
        return !fail(tabId, data);
      });
      return sends;
    }

    it("runs the workflow on every selected terminal, one history record each", async () => {
      seedTwoTerminals();
      const sends = captureSends();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("uptime")])] });

      await useAppStore.getState().runWorkflow("w1", { targetTabIds: ["tab-a", "tab-b"] });

      expect(sends).toEqual([
        ["tab-a", "uptime\n"],
        ["tab-b", "uptime\n"],
      ]);
      const recorded = vi.mocked(apiRecordWorkflowRun).mock.calls.map(([r]) => r.tabId);
      expect(recorded).toEqual(["tab-a", "tab-b"]);
      expect(toast.success).toHaveBeenCalledWith(
        "Ran automation “Workflow w1” on 2 terminals",
        expect.objectContaining({ id: "workflow-run-w1-fanout" })
      );
    });

    it("skips a disconnected terminal and reports it", async () => {
      seedTwoTerminals(null);
      const sends = captureSends();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("uptime")])] });

      await useAppStore.getState().runWorkflow("w1", { targetTabIds: ["tab-a", "tab-b"] });

      expect(sends).toEqual([["tab-a", "uptime\n"]]);
      expect(toast.info).toHaveBeenCalledWith(
        "Ran automation “Workflow w1” on 1 terminal",
        expect.objectContaining({ description: expect.stringContaining("1 skipped") })
      );
    });

    it("records one run per terminal, and one nested run per called automation on each (#5818)", async () => {
      seedTwoTerminals();
      captureSends();
      recordedRuns.length = 0;
      recordedMacroRuns.length = 0;
      const macro: Macro = {
        id: "m1",
        name: "tail log",
        tags: [],
        steps: [{ data: "x", delayMs: 0 }],
        createdAt: "",
        updatedAt: "",
      };
      useAppStore.setState({
        macros: [macro],
        workflows: [
          workflow("w1", [
            {
              kind: "loop",
              loop: { kind: "count", count: 5 },
              body: [{ kind: "run-macro", macroId: "m1" }],
            },
            { kind: "run-macro", macroId: "m1" },
          ]),
        ],
      });

      await useAppStore.getState().runWorkflow("w1", { targetTabIds: ["tab-a", "tab-b"] });

      await vi.waitFor(() => expect(recordedRuns).toHaveLength(4));
      expect(recordedRuns.map((r) => `${r.automationId} ${r.tabId}`).sort()).toEqual([
        "m1 tab-a",
        "m1 tab-b",
        "w1 tab-a",
        "w1 tab-b",
      ]);
      expect(recordedMacroRuns).toEqual([]);
    });

    it("refuses when none of the selected terminals are connected", async () => {
      seedTwoTerminals(null);
      const sends = captureSends();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("uptime")])] });

      await useAppStore.getState().runWorkflow("w1", { targetTabIds: ["tab-b", "missing"] });

      expect(sends).toEqual([]);
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't run “Workflow w1”",
        expect.objectContaining({
          description: "None of the selected terminals are connected.",
        })
      );
    });

    it("keeps going after one target fails and names it in the summary", async () => {
      seedTwoTerminals();
      const sends = captureSends((tabId) => tabId === "tab-a");
      useAppStore.setState({ workflows: [workflow("w1", [cmd("deploy")])] });

      await useAppStore.getState().runWorkflow("w1", { targetTabIds: ["tab-a", "tab-b"] });

      expect(sends.map(([tabId]) => tabId)).toEqual(["tab-a", "tab-b"]);
      expect(toast.error).toHaveBeenCalledWith(
        "“Workflow w1” failed at step 1 (Run command: deploy) on web-1",
        expect.objectContaining({ description: expect.stringContaining("1 of 2 completed") })
      );
    });

    /** Sends that hold on `hold\n` until `release()`; `held` resolves per tab once held. */
    function holdingSends() {
      const sends: [string, string][] = [];
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const heldTabs = new Map<string, () => void>();
      const held = (tabId: string) => new Promise<void>((r) => heldTabs.set(tabId, r));
      const waiting = { a: held("tab-a"), b: held("tab-b") };
      registerTerminalInputInjector(async (tabId, data) => {
        sends.push([tabId, data]);
        if (data === "hold\n") {
          heldTabs.get(tabId)?.();
          await gate;
        }
        return true;
      });
      return { sends, release, waiting };
    }

    describe("step by step runs side by side (#6042)", () => {
      beforeEach(() => {
        recordedRuns.length = 0;
        useAppStore.setState({
          workflows: [workflow("w1", [cmd("hold"), cmd("after")]), workflow("w2", [cmd("w2cmd")])],
        });
      });
      const sentOn = (sends: [string, string][], tabId: string) =>
        sends.filter(([t]) => t === tabId).map(([, data]) => data);

      it("a run on another terminal leaves the running one alone", async () => {
        seedTwoTerminals();
        const { sends, release, waiting } = holdingSends();
        const first = useAppStore.getState().runWorkflow("w1", { targetTabId: "tab-a" });
        await waiting.a;
        await useAppStore.getState().runWorkflow("w2", { targetTabId: "tab-b" });
        release();
        await first;
        expect(sentOn(sends, "tab-a")).toEqual(["hold\n", "after\n"]);
        expect(sentOn(sends, "tab-b")).toEqual(["w2cmd\n"]);
        expect(recordedRuns.map((r) => r.status)).toEqual(["completed", "completed"]);
      });

      it("a run in the same terminal stops it, and its History says what did", async () => {
        seedTwoTerminals();
        const { sends, release, waiting } = holdingSends();
        const first = useAppStore.getState().runWorkflow("w1", { targetTabId: "tab-a" });
        await waiting.a;
        const second = useAppStore.getState().runWorkflow("w2", { targetTabId: "tab-a" });
        release();
        await Promise.all([first, second]);
        expect(sentOn(sends, "tab-a")).toEqual(["hold\n", "w2cmd\n"]);
        const stopped = recordedRuns.find((r) => r.automationId === "w1");
        expect(stopped?.status).toBe("cancelled");
        expect(stopped?.error).toBe("“Workflow w2” was started in this terminal");
      });

      it("a fan-out loses only its target in the terminal a new run takes", async () => {
        seedTwoTerminals();
        const { sends, release, waiting } = holdingSends();
        const fan = useAppStore.getState().runWorkflow("w1", { targetTabIds: ["tab-a", "tab-b"] });
        await Promise.all([waiting.a, waiting.b]);
        const second = useAppStore.getState().runWorkflow("w2", { targetTabId: "tab-b" });
        release();
        await Promise.all([fan, second]);
        expect(sentOn(sends, "tab-a")).toEqual(["hold\n", "after\n"]);
        expect(sentOn(sends, "tab-b")).toEqual(["hold\n", "w2cmd\n"]);
      });

      it("a queued fan-out target does not start in a terminal a new run took (#5984)", async () => {
        seedTwoTerminals();
        const { sends, release, waiting } = holdingSends();
        const fan = useAppStore
          .getState()
          .runWorkflow("w1", { targetTabIds: ["tab-a", "tab-b"], concurrency: 1 });
        await waiting.a;
        await useAppStore.getState().runWorkflow("w2", { targetTabId: "tab-b" });
        release();
        await fan;
        expect(sentOn(sends, "tab-a")).toEqual(["hold\n", "after\n"]);
        expect(sentOn(sends, "tab-b")).toEqual(["w2cmd\n"]);
        // Its History says it never started, and why (#6133).
        const notRun = recordedRuns.find((r) => r.automationId === "w1" && r.tabId === "tab-b");
        expect(notRun).toMatchObject({
          status: "cancelled",
          stepsCompleted: 0,
          error: "Not run: “Workflow w2” was started in this terminal",
        });
        expect(notRun?.startedAt).toBe(notRun?.endedAt);
        // It was never shown as started.
        const shownOn = transport.dispatched
          .filter((i) => i.kind === "workflow.runStarted")
          .map((i) => [
            (i.payload as { workflowId: string }).workflowId,
            (i.payload as { tabId: string }).tabId,
          ]);
        expect(shownOn).not.toContainEqual(["w1", "tab-b"]);
      });

      it("a queued target that Stop all stopped says it never started (#6133)", async () => {
        seedTwoTerminals();
        const { release, waiting } = holdingSends();
        const fan = useAppStore
          .getState()
          .runWorkflow("w1", { targetTabIds: ["tab-a", "tab-b"], concurrency: 1 });
        await waiting.a;
        useAppStore.getState().cancelWorkflowRun();
        release();
        await fan;
        const runs = recordedRuns.map((r) => [r.tabId, r.status, r.stepsCompleted, r.error]);
        expect(runs).toContainEqual(["tab-a", "cancelled", 1, undefined]);
        expect(runs).toContainEqual([
          "tab-b",
          "cancelled",
          0,
          "Not run: it was stopped before its turn",
        ]);
      });

      it("a run whose seam throws ends failed, recorded, and frees the way (#6042)", async () => {
        seedTwoTerminals();
        registerTerminalInputInjector(async (_tabId, data) => {
          if (data === "hold\n") throw new Error("the injector broke");
          return true;
        });
        await useAppStore.getState().runWorkflow("w1", { targetTabId: "tab-a" });
        expect(recordedRuns.map((r) => [r.automationId, r.status, r.error])).toEqual([
          ["w1", "failed", "the injector broke"],
        ]);
        // Nothing is left in flight, so schedules and triggers are not held off.
        expect(activeWorkflowRunCount()).toBe(0);
      });

      it("a run beside another keeps that one's output panel (#6042)", async () => {
        seedTwoTerminals();
        const { release, waiting } = holdingSends();
        const first = useAppStore.getState().runWorkflow("w1", { targetTabId: "tab-a" });
        await waiting.a;
        await dispatchWorkflowOutputOpened({
          runId: "beside-run",
          workflowId: "w1",
          workflowName: "Workflow w1",
          program: "make",
          args: [],
        });
        openWorkflowOutputContent("w1", "beside-run");
        appendWorkflowOutputLine({ id: 0, stream: "stdout", text: "kept" }, "beside-run");
        await useAppStore.getState().runWorkflow("w2", { targetTabId: "tab-b" });
        expect(currentWorkflowOutputContent()?.lines.map((l) => l.text)).toEqual(["kept"]);
        expect(regionView().output).not.toBeNull();
        release();
        await first;
      });

      it("stop all still stops every run, side by side or not", async () => {
        seedTwoTerminals();
        const { sends, release, waiting } = holdingSends();
        const first = useAppStore.getState().runWorkflow("w1", { targetTabId: "tab-a" });
        const second = useAppStore.getState().runWorkflow("w1", { targetTabId: "tab-b" });
        await Promise.all([waiting.a, waiting.b]);
        useAppStore.getState().cancelWorkflowRun();
        release();
        await Promise.all([first, second]);
        expect(sends.map(([, data]) => data)).not.toContain("after\n");
        // Stopped by the user: no other run is named.
        expect(recordedRuns.map((r) => [r.status, r.error])).toEqual([
          ["cancelled", undefined],
          ["cancelled", undefined],
        ]);
      });
    });

    it("cancel-all stops every target", async () => {
      seedTwoTerminals();
      const sends: [string, string][] = [];
      registerTerminalInputInjector(async (tabId, data) => {
        sends.push([tabId, data]);
        useAppStore.getState().cancelWorkflowRun();
        return true;
      });
      useAppStore.setState({ workflows: [workflow("w1", [cmd("one"), cmd("two")])] });

      await useAppStore.getState().runWorkflow("w1", { targetTabIds: ["tab-a", "tab-b"] });

      expect(sends).toEqual([["tab-a", "one\n"]]);
      expect(toast.info).toHaveBeenCalledWith(
        "“Workflow w1” stopped",
        expect.objectContaining({ id: "workflow-run-w1-fanout" })
      );
    });

    it("records tolerated continue-on-error failures in the run history", async () => {
      seedConnectedTerminal();
      captureSends((_tabId, data) => data === "cleanup\n");
      useAppStore.setState({
        workflows: [workflow("w1", [{ ...cmd("cleanup"), continueOnError: true }, cmd("next")])],
      });

      await useAppStore.getState().runWorkflow("w1");

      const run = vi.mocked(apiRecordWorkflowRun).mock.calls[0][0];
      expect(run.status).toBe("completed");
      expect(run.continuedFailures).toBe(1);
      expect(toast.info).toHaveBeenCalledWith(
        "Ran automation “Workflow w1” with 1 tolerated step failure",
        expect.anything()
      );
    });

    /** Seed `n` connected terminal tabs `tab-0..tab-(n-1)` titled `host-<i>`. */
    function seedTerminals(n: number): string[] {
      const tabs: TerminalTab[] = Array.from({ length: n }, (_, i) => ({
        id: `tab-${i}`,
        sessionId: `sess-${i}`,
        title: `host-${i}`,
        connectionType: "local",
        contentType: "terminal",
        config: { type: "local", config: {} },
        panelId: "leaf-1",
        isActive: i === 0,
      }));
      const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs, activeTabId: "tab-0" };
      seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
      return tabs.map((t) => t.id);
    }

    /** An injector that holds every `hold` send until released, tracking how many
     * targets are inside a held send at once. */
    function holdingInjector() {
      const sends: [string, string][] = [];
      let inFlight = 0;
      let maxInFlight = 0;
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      registerTerminalInputInjector(async (tabId, data) => {
        sends.push([tabId, data]);
        if (data === "hold\n") {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await gate;
          inFlight--;
        }
        return true;
      });
      return {
        sends,
        release: () => release(),
        inFlight: () => inFlight,
        maxInFlight: () => maxInFlight,
      };
    }

    it("runs the targets concurrently, each keyed in the region (#3418)", async () => {
      seedTwoTerminals();
      const inj = holdingInjector();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("hold"), cmd("after")])] });

      const done = useAppStore.getState().runWorkflow("w1", { targetTabIds: ["tab-a", "tab-b"] });
      // Both targets are inside their first step at the same time.
      await vi.waitFor(() => expect(inj.inFlight()).toBe(2));
      await vi.waitFor(() => expect(regionView().runs).toHaveLength(2));
      const runs = regionView().runs;
      expect(runs.map((r) => r.tabId)).toEqual(["tab-a", "tab-b"]);
      expect(runs.map((r) => r.label)).toEqual(["web-1", "web-2"]);
      expect(new Set(runs.map((r) => r.runId)).size).toBe(2);
      expect(toast.loading).toHaveBeenCalledWith(
        "Running automation “Workflow w1” on 2 terminals…",
        expect.objectContaining({ description: "2 running" })
      );

      inj.release();
      await done;
      expect(inj.sends.filter(([, d]) => d === "after\n")).toHaveLength(2);
      expect(regionView().runs).toEqual([]);
      expect(vi.mocked(apiRecordWorkflowRun)).toHaveBeenCalledTimes(2);
    });

    it("caps concurrency at WORKFLOW_FANOUT_CONCURRENCY and queues the rest", async () => {
      const ids = seedTerminals(WORKFLOW_FANOUT_CONCURRENCY + 2);
      const inj = holdingInjector();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("hold")])] });

      const done = useAppStore.getState().runWorkflow("w1", { targetTabIds: ids });
      await vi.waitFor(() => expect(inj.inFlight()).toBe(WORKFLOW_FANOUT_CONCURRENCY));
      // The two extra targets are queued, not started.
      expect(regionView().runs).toHaveLength(WORKFLOW_FANOUT_CONCURRENCY);
      expect(toast.loading).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ description: "8 running · 2 queued" })
      );

      inj.release();
      await done;
      expect(inj.maxInFlight()).toBe(WORKFLOW_FANOUT_CONCURRENCY);
      expect(inj.sends).toHaveLength(ids.length);
      expect(toast.success).toHaveBeenCalledWith(
        `Ran automation “Workflow w1” on ${ids.length} terminals`,
        expect.anything()
      );
    });

    it("runs one target at a time with concurrency 1", async () => {
      const ids = seedTerminals(3);
      const inj = holdingInjector();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("hold")])] });

      const done = useAppStore.getState().runWorkflow("w1", { targetTabIds: ids, concurrency: 1 });
      await vi.waitFor(() => expect(inj.inFlight()).toBe(1));
      inj.release();
      await done;
      expect(inj.maxInFlight()).toBe(1);
      expect(inj.sends.map(([tabId]) => tabId)).toEqual(ids);
    });

    it("cancel-all mid-run stops running targets and starts no queued one", async () => {
      const ids = seedTerminals(WORKFLOW_FANOUT_CONCURRENCY + 2);
      const inj = holdingInjector();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("hold"), cmd("after")])] });

      const done = useAppStore.getState().runWorkflow("w1", { targetTabIds: ids });
      await vi.waitFor(() => expect(inj.inFlight()).toBe(WORKFLOW_FANOUT_CONCURRENCY));
      useAppStore.getState().cancelWorkflowRun();
      inj.release();
      await done;

      // No target reached its second step, and the queued two never started.
      expect(inj.sends.filter(([, d]) => d === "after\n")).toEqual([]);
      expect(inj.sends).toHaveLength(WORKFLOW_FANOUT_CONCURRENCY);
      expect(regionView().runs).toEqual([]);
      const recorded = vi.mocked(apiRecordWorkflowRun).mock.calls.map(([r]) => [r.status, r.error]);
      // The queued two say in the History that they never started (#6133).
      expect(recorded).toEqual([
        ...Array(WORKFLOW_FANOUT_CONCURRENCY).fill(["cancelled", undefined]),
        ["cancelled", "Not run: it was stopped before its turn"],
        ["cancelled", "Not run: it was stopped before its turn"],
      ]);
      expect(toast.info).toHaveBeenCalledWith(
        "“Workflow w1” stopped",
        expect.objectContaining({ description: expect.stringContaining("10 not finished") })
      );
    });

    it("cancels one target by run id while its siblings keep going", async () => {
      seedTwoTerminals();
      const inj = holdingInjector();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("hold"), cmd("after")])] });

      const done = useAppStore.getState().runWorkflow("w1", { targetTabIds: ["tab-a", "tab-b"] });
      await vi.waitFor(() => expect(regionView().runs).toHaveLength(2));
      await vi.waitFor(() => expect(inj.inFlight()).toBe(2));
      const runA = regionView().runs.find((r) => r.tabId === "tab-a");
      useAppStore.getState().cancelWorkflowRun(runA?.runId);
      inj.release();
      await done;

      expect(inj.sends.filter(([, d]) => d === "after\n")).toEqual([["tab-b", "after\n"]]);
      const byTab = Object.fromEntries(
        vi.mocked(apiRecordWorkflowRun).mock.calls.map(([r]) => [r.tabId, r.status])
      );
      expect(byTab).toEqual({ "tab-a": "cancelled", "tab-b": "completed" });
    });

    it("keeps the other targets running when one fails mid-run", async () => {
      seedTwoTerminals();
      const sends = captureSends((tabId, data) => tabId === "tab-a" && data === "one\n");
      useAppStore.setState({ workflows: [workflow("w1", [cmd("one"), cmd("two")])] });

      await useAppStore.getState().runWorkflow("w1", { targetTabIds: ["tab-a", "tab-b"] });

      expect(sends).toContainEqual(["tab-b", "two\n"]);
      expect(sends).not.toContainEqual(["tab-a", "two\n"]);
      const byTab = Object.fromEntries(
        vi.mocked(apiRecordWorkflowRun).mock.calls.map(([r]) => [r.tabId, r.status])
      );
      expect(byTab).toEqual({ "tab-a": "failed", "tab-b": "completed" });
    });

    it("asks apart about the same command of one's own and of a called automation (#6019)", async () => {
      seedTwoTerminals();
      captureSends();
      seedSettings({
        experimentalFeaturesEnabled: true,
        workflowLocalProcessEnabled: true,
        workflowLocalProcessAllowlist: [],
      });
      useAppStore.setState(
        automationLibraryState([
          auto("outer", [lpStep, { kind: "run-automation", automationId: "inner" }]),
          auto("inner", [lpStep]),
        ])
      );
      const run = useAppStore
        .getState()
        .runAutomation("outer", { targetTabIds: ["tab-a", "tab-b"] });
      await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
      useAppStore.getState().resolveLocalProcessPrompt("once");
      await vi.waitFor(() => expect(invokeRunLocalProcess).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
      useAppStore.getState().resolveLocalProcessPrompt("cancel");
      await run;
      expect(invokeRunLocalProcess).toHaveBeenCalledTimes(2);
    });

    it("asks for local-process authorization once for all concurrent targets", async () => {
      seedTwoTerminals();
      captureSends();
      seedSettings({
        experimentalFeaturesEnabled: true,
        workflowLocalProcessEnabled: true,
        workflowLocalProcessAllowlist: [],
      });
      useAppStore.setState({
        workflows: [workflow("w1", [{ kind: "run-local-process", program: "echo", args: ["hi"] }])],
      });

      const done = useAppStore.getState().runWorkflow("w1", { targetTabIds: ["tab-a", "tab-b"] });
      await vi.waitFor(() => expect(useAppStore.getState().localProcessPrompt).not.toBeNull());
      // One answer for all of them: it names every terminal it is for (#6132).
      const terminals = useAppStore.getState().localProcessPrompt?.terminals;
      useAppStore.getState().resolveLocalProcessPrompt("once");
      await done;

      expect(useAppStore.getState().localProcessPrompt).toBeNull();
      expect(terminals).toEqual(["web-1", "web-2"]);
      expect(invokeRunLocalProcess).toHaveBeenCalledTimes(2);
      const statuses = vi.mocked(apiRecordWorkflowRun).mock.calls.map(([r]) => r.status);
      expect(statuses).toEqual(["completed", "completed"]);
    });

    it("retries a failing step and shows the attempt in the progress toast", async () => {
      seedConnectedTerminal();
      let calls = 0;
      const sends = captureSends(() => ++calls === 1);
      useAppStore.setState({
        workflows: [workflow("w1", [{ ...cmd("flaky"), retry: { count: 2 } }])],
      });

      await useAppStore.getState().runWorkflow("w1");

      expect(sends).toHaveLength(2);
      expect(toast.loading).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ description: "Retrying step 1 (attempt 2 of 3)" })
      );
      const run = vi.mocked(apiRecordWorkflowRun).mock.calls[0][0];
      expect(run.status).toBe("completed");
      expect(run.continuedFailures).toBeUndefined();
    });
  });

  describe("parameter prompt, target guards and history replies (#2979)", () => {
    const withParam = (): Workflow => ({
      ...workflow("wp", [cmd("deploy ${env}")]),
      parameters: [{ name: "env", type: "string", required: true }],
    });

    it("prompts for parameters and runs with the collected values", async () => {
      seedConnectedTerminal();
      useAppStore.setState({ workflows: [withParam()] });

      const run = useAppStore.getState().runWorkflow("wp");
      await vi.waitFor(() => expect(useAppStore.getState().workflowParamPrompt).not.toBeNull());
      expect(useAppStore.getState().workflowParamPrompt).toMatchObject({
        workflowName: "Workflow wp",
        parameters: [{ name: "env" }],
      });
      useAppStore.getState().resolveWorkflowParamPrompt({ env: "prod" });
      await run;

      expect(useAppStore.getState().workflowParamPrompt).toBeNull();
      expect(injected).toEqual(["deploy prod\n"]);
    });

    it("cancelling the parameter prompt aborts the run before anything is sent", async () => {
      seedConnectedTerminal();
      useAppStore.setState({ workflows: [withParam()] });

      const run = useAppStore.getState().runWorkflow("wp");
      await vi.waitFor(() => expect(useAppStore.getState().workflowParamPrompt).not.toBeNull());
      useAppStore.getState().resolveWorkflowParamPrompt(null);
      // A second resolve (double click) is a no-op once the prompt has closed.
      useAppStore.getState().resolveWorkflowParamPrompt({ env: "late" });
      await run;

      expect(injected).toEqual([]);
      expect(toast.info).toHaveBeenCalledWith("“Workflow wp” was not run");
      expect(apiRecordWorkflowRun).not.toHaveBeenCalled();
    });

    it("refuses an empty multi-target selection", async () => {
      seedConnectedTerminal();
      useAppStore.setState({ workflows: [workflow("w1", [cmd("ls")])] });

      await useAppStore.getState().runWorkflow("w1", { targetTabIds: [] });

      expect(injected).toEqual([]);
      expect(toast.warning).toHaveBeenCalledWith("No terminals selected to run the automation on", {
        duration: 4000,
        history: false,
      });
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("names the single selected terminal when it is not connected", async () => {
      seedConnectedTerminal("tab-active", null);
      useAppStore.setState({ workflows: [workflow("w1", [cmd("ls")])] });

      await useAppStore.getState().runWorkflow("w1", { targetTabIds: ["tab-active"] });

      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't run “Workflow w1”",
        expect.objectContaining({ description: "term is not connected: Not connected." })
      );
    });

    it("cancelWorkflowRun(runId) is a no-op for a run that is not in flight", () => {
      expect(() => useAppStore.getState().cancelWorkflowRun("no-such-run")).not.toThrow();
    });

    it("stores an empty history when the backend replies with a non-array", async () => {
      useAppStore.setState({ automationRuns: [{ id: "stale" }] as never });
      vi.mocked(apiListWorkflowRuns).mockResolvedValueOnce(null as never);
      await useAppStore.getState().loadAutomationRuns();
      expect(useAppStore.getState().automationRuns).toEqual([]);

      useAppStore.setState({ automationRuns: [{ id: "stale" }] as never });
      vi.mocked(apiClearWorkflowRunHistory).mockResolvedValueOnce(undefined as never);
      await useAppStore.getState().clearAutomationRuns();
      expect(useAppStore.getState().automationRuns).toEqual([]);
    });
  });
});

describe("appStore — on-connect trigger dispatch (#1855)", () => {
  let injected: string[];

  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    resetOnConnectDispatchState();
    injected = [];
    registerTerminalInputInjector(async (_tabId, data) => {
      injected.push(data);
      return true;
    });
  });

  afterEach(() => {
    registerTerminalInputInjector(null);
    vi.restoreAllMocks();
  });

  /** Seed a terminal tab opened from `connectionId`, not yet connected. */
  function seedUnconnectedTab(connectionId: string | undefined, tabId = "tab-oc") {
    const tab: TerminalTab = {
      id: tabId,
      sessionId: null,
      title: "term",
      connectionType: "ssh",
      contentType: "terminal",
      config: { type: "ssh", config: {} },
      panelId: "leaf-1",
      isActive: true,
      ...(connectionId ? { connectionId } : {}),
    };
    const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs: [tab], activeTabId: tabId };
    seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
    // The exited guard is region-only now (#2625); this tab has no session id so the
    // run guard short-circuits before it, no region reset needed.
  }

  function onConnectWorkflow(id: string, connectionIds: string[]): Workflow {
    return {
      ...workflow(id, [cmd(`echo ${id}`)]),
      triggers: [{ kind: "on-connect", connectionIds }],
    };
  }

  it("runs an on-connect workflow when a bound connection's session opens", async () => {
    useAppStore.setState({ workflows: [onConnectWorkflow("wf-a", ["conn-1"])] });
    seedUnconnectedTab("conn-1");

    useAppStore.getState().setTabSessionId("tab-oc", "sess-oc-1");

    await vi.waitFor(() => expect(injected).toContain("echo wf-a\n"));
  });

  it("runs beside a run in another terminal (#6042)", async () => {
    setWorkflowRunViewForTest({
      run: {
        runId: "r",
        workflowId: "other",
        workflowName: "Health check",
        tabId: "t",
        label: "web-1",
        total: 2,
        completed: 0,
      },
      output: null,
    });
    useAppStore.setState({ workflows: [onConnectWorkflow("wf-a", ["conn-1"])] });
    seedUnconnectedTab("conn-1");
    useAppStore.getState().setTabSessionId("tab-oc", "sess-oc-1");
    await vi.waitFor(() => expect(injected).toContain("echo wf-a\n"));
    setWorkflowRunViewForTest({ run: null, output: null });
  });

  it("never stops a run in progress in its terminal, and says so (#6042)", async () => {
    const error = vi.spyOn(toast, "error");
    setWorkflowRunViewForTest({
      run: {
        runId: "r",
        workflowId: "other",
        workflowName: "Health check",
        tabId: "tab-oc",
        label: "web-1",
        total: 2,
        completed: 0,
      },
      output: null,
    });
    useAppStore.setState({ workflows: [onConnectWorkflow("wf-a", ["conn-1"])] });
    seedUnconnectedTab("conn-1");
    useAppStore.getState().setTabSessionId("tab-oc", "sess-oc-1");
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(expect.stringMatching(/was not run$/), {
        description: "“Health check” is running in web-1, at step 1 of 2.",
      })
    );
    expect(injected).toEqual([]);
    setWorkflowRunViewForTest({ run: null, output: null });
  });

  it("does not type where keys of another automation are typed (#6042)", async () => {
    const error = vi.spyOn(toast, "error");
    useAppStore.setState({
      workflows: [onConnectWorkflow("wf-a", ["conn-1"])],
      macroPlayback: { macroId: "m", macroName: "Login", tabId: "tab-oc", total: 2, played: 1 },
    });
    seedUnconnectedTab("conn-1");
    useAppStore.getState().setTabSessionId("tab-oc", "sess-oc-1");
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(expect.stringMatching(/was not run$/), expect.anything())
    );
    expect(injected).toEqual([]);
    useAppStore.setState({ macroPlayback: null });
  });

  it.each([
    [false, 0],
    [true, 1],
  ])(
    "a local-process workflow on connect: experimental %s spawns %i (#5988)",
    async (experimentalFeaturesEnabled, spawns) => {
      vi.spyOn(toast, "error");
      invokeRunLocalProcess.mockClear();
      seedSettings({
        experimentalFeaturesEnabled,
        workflowLocalProcessEnabled: true,
        workflowLocalProcessAllowlist: ["make"],
      });
      useAppStore.setState({
        workflows: [
          {
            ...onConnectWorkflow("wf-a", ["conn-1"]),
            steps: [cmd("typed"), { kind: "run-local-process", program: "make", args: [] }],
          },
        ],
      });
      seedUnconnectedTab("conn-1");

      useAppStore.getState().setTabSessionId("tab-oc", "sess-oc-1");

      if (experimentalFeaturesEnabled) {
        await vi.waitFor(() => expect(invokeRunLocalProcess).toHaveBeenCalledTimes(1));
      } else {
        await vi.waitFor(() => expectRefusedUpFront("wf-a"));
      }
      expect(invokeRunLocalProcess).toHaveBeenCalledTimes(spawns);
      expect(injected).toEqual(experimentalFeaturesEnabled ? ["typed\n"] : []);
    }
  );

  it("does not run for a connection with no matching on-connect trigger", async () => {
    useAppStore.setState({ workflows: [onConnectWorkflow("wf-a", ["conn-other"])] });
    seedUnconnectedTab("conn-1");

    useAppStore.getState().setTabSessionId("tab-oc", "sess-oc-2");

    await new Promise((r) => setTimeout(r, 20));
    expect(injected).toEqual([]);
  });

  it("fires at most once per session open", async () => {
    useAppStore.setState({ workflows: [onConnectWorkflow("wf-a", ["conn-1"])] });
    seedUnconnectedTab("conn-1");

    useAppStore.getState().setTabSessionId("tab-oc", "sess-oc-3");
    await vi.waitFor(() => expect(injected).toContain("echo wf-a\n"));
    // A redundant session-open signal for the same session must not re-run it.
    useAppStore.getState().setTabSessionId("tab-oc", "sess-oc-3");
    await new Promise((r) => setTimeout(r, 20));

    expect(injected.filter((d) => d === "echo wf-a\n")).toHaveLength(1);
  });

  describe("dispatch record teardown (#4784)", () => {
    const runs = () => injected.filter((d) => d === "echo wf-a\n").length;
    const settle = () => new Promise((r) => setTimeout(r, 20));

    beforeEach(() => {
      useAppStore.setState({ workflows: [onConnectWorkflow("wf-a", ["conn-1"])] });
    });

    it("drops the record when the tab closes", async () => {
      seedUnconnectedTab("conn-1");
      useAppStore.getState().setTabSessionId("tab-oc", "sess-close");
      await vi.waitFor(() => expect(runs()).toBe(1));
      expect(onConnectDispatchRecordCount()).toBe(1);

      useAppStore.getState().closeTab("tab-oc", "leaf-1");

      expect(onConnectDispatchRecordCount()).toBe(0);
    });

    it("drops the record when the session disconnects with a clean exit", async () => {
      seedUnconnectedTab("conn-1");
      useAppStore.getState().setTabSessionId("tab-oc", "sess-exit");
      await vi.waitFor(() => expect(runs()).toBe(1));

      // The terminal clears the tab's session id, then reports the exit.
      useAppStore.getState().setTabSessionId("tab-oc", null);
      useAppStore.getState().setTerminalExited("tab-oc", { code: 0, reason: "clean" });

      expect(onConnectDispatchRecordCount()).toBe(0);
    });

    it("keeps the guard across a drop and a reconnect that re-attaches the same session", async () => {
      seedUnconnectedTab("conn-1");
      useAppStore.getState().setTabSessionId("tab-oc", "sess-keep");
      await vi.waitFor(() => expect(runs()).toBe(1));

      useAppStore.getState().setTabSessionId("tab-oc", null);
      useAppStore.getState().setTerminalExited("tab-oc", { code: null, reason: "dropped" });
      // A persistent session whose transport recovered re-attaches the same id.
      useAppStore.getState().setTabSessionId("tab-oc", "sess-keep");
      await settle();

      expect(runs()).toBe(1);
      expect(onConnectDispatchRecordCount()).toBe(1);
    });

    it("releases the old session's record when a reconnect binds a fresh session", async () => {
      seedUnconnectedTab("conn-1");
      useAppStore.getState().setTabSessionId("tab-oc", "sess-old");
      await vi.waitFor(() => expect(runs()).toBe(1));

      useAppStore.getState().setTabSessionId("tab-oc", "sess-new");
      await vi.waitFor(() => expect(runs()).toBe(2));

      expect(onConnectDispatchRecordCount()).toBe(1);
    });

    it("does not grow across many open/close cycles", async () => {
      for (let i = 0; i < 25; i++) {
        seedUnconnectedTab("conn-1", `tab-cycle-${i}`);
        useAppStore.getState().setTabSessionId(`tab-cycle-${i}`, `sess-cycle-${i}`);
        useAppStore.getState().closeTab(`tab-cycle-${i}`, "leaf-1");
        expect(onConnectDispatchRecordCount()).toBe(0);
      }
      await settle();
    });
  });

  it("does not run on-connect workflows for a tab with no connection id", async () => {
    useAppStore.setState({ workflows: [onConnectWorkflow("wf-a", ["conn-1"])] });
    seedUnconnectedTab(undefined);

    useAppStore.getState().setTabSessionId("tab-oc", "sess-oc-4");

    await new Promise((r) => setTimeout(r, 20));
    expect(injected).toEqual([]);
  });
});

describe("appStore — scheduled runs", () => {
  let injected: { tabId: string; data: string }[];
  let transport: WorkflowStoreTransport;
  const sessionHarness = installSessionLifecycleHarness();

  const store = { getState: useAppStore.getState, setState: useAppStore.setState };
  const fire = (overrides: Partial<ScheduleFire> = {}): ScheduleFire => ({
    token: "tok-1",
    scheduleId: "sch-1",
    scheduleName: "Health",
    action: { kind: "automation", automationId: "w1" },
    targets: { kind: "connections", connectionIds: ["conn-a"] },
    catchUp: false,
    ...overrides,
  });

  /** Three connected tabs: conn-a, conn-b, and an ad-hoc tab (the active one). */
  function seedTabs() {
    const mk = (id: string, connectionId?: string, isActive = false): TerminalTab => ({
      id,
      sessionId: `sess-${id}`,
      title: id,
      connectionType: "ssh",
      contentType: "terminal",
      config: { type: "ssh", config: {} },
      panelId: "leaf-1",
      isActive,
      ...(connectionId ? { connectionId } : {}),
    });
    const tabs = [mk("tab-a", "conn-a"), mk("tab-b", "conn-b"), mk("tab-adhoc", undefined, true)];
    const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs, activeTabId: "tab-adhoc" };
    seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
  }

  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    savedWorkflows.length = 0;
    recordedRuns.length = 0;
    injected = [];
    invokeRunLocalProcess.mockClear();
    vi.mocked(apiRecordWorkflowRun).mockClear();
    transport = new WorkflowStoreTransport();
    setWorkflowTransportForTest(transport);
    registerTerminalInputInjector(async (tabId, data) => {
      injected.push({ tabId, data });
      return true;
    });
    seedTabs();
  });

  afterEach(() => {
    registerTerminalInputInjector(null);
    stopWorkflowSubscription();
    setWorkflowTransportForTest(null);
    vi.restoreAllMocks();
  });

  it("runs only on the target connection's terminal and records a scheduled run", async () => {
    useAppStore.setState({ workflows: [workflow("w1", [cmd("uptime")])] });

    const report = await executeScheduledRun(fire(), store);

    // Never the active ad-hoc tab, never the other connection.
    expect(injected).toEqual([{ tabId: "tab-a", data: "uptime\n" }]);
    await vi.waitFor(() => expect(apiRecordWorkflowRun).toHaveBeenCalledTimes(1));
    const run = vi.mocked(apiRecordWorkflowRun).mock.calls[0][0];
    expect(run.origin).toBe("scheduled");
    expect(run.tabId).toBe("tab-a");
    // The report links the schedule attempt to the run-history record (#3528).
    expect(report).toEqual({ outcome: "completed", targetsRun: 1, runIds: [run.id] });
  });

  it("records a Run now… as the user's run, stoppable from the row while it runs (#9551)", async () => {
    useAppStore.setState({ workflows: [workflow("w1", [cmd("uptime")])] });
    const stoppable: boolean[] = [];
    registerTerminalInputInjector(async (tabId, data) => {
      stoppable.push(canStopScheduledRun("sch-1"));
      injected.push({ tabId, data });
      return true;
    });

    const report = await executeScheduledRun(fire({ manual: true }), store);

    expect(report).toMatchObject({ outcome: "completed", targetsRun: 1 });
    await vi.waitFor(() => expect(apiRecordWorkflowRun).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiRecordWorkflowRun).mock.calls[0][0].origin).toBe("manual");
    // The row's Stop reaches the run while it types, and not after.
    expect(stoppable).toEqual([true]);
    expect(canStopScheduledRun("sch-1")).toBe(false);
  });

  it("skips an automation that waits for the user: nobody is there (#6025)", async () => {
    const waits = { kind: "wait-for-user" } as unknown as WorkflowStep;
    useAppStore.setState({ workflows: [workflow("w1", [cmd("sudo -v"), waits, cmd("ls")])] });
    const connectMissing = vi.fn();
    const report = await executeScheduledRun(fire(), store, { connectMissing });
    expect(report).toMatchObject({ outcome: "skipped", targetsRun: 0 });
    expect(report.message).toContain("nobody is there on a schedule");
    expect(injected).toEqual([]);
    expect(connectMissing).not.toHaveBeenCalled();
  });

  it("runs on every member of a broadcast group", async () => {
    seedSettings({
      broadcastGroups: [{ id: "g1", name: "Web", connectionIds: ["conn-a", "conn-b"] }],
    });
    useAppStore.setState({ workflows: [workflow("w1", [cmd("df -h")])] });

    const report = await executeScheduledRun(
      fire({ targets: { kind: "broadcast-group", groupId: "g1" } }),
      store
    );

    expect(report).toMatchObject({ outcome: "completed", targetsRun: 2 });
    expect(report.runIds).toHaveLength(2);
    expect(injected.map((i) => i.tabId).sort()).toEqual(["tab-a", "tab-b"]);
  });

  it("offers Stop and Hide on its progress toast; Stop stops the runs in flight (#9497)", async () => {
    seedSettings({
      broadcastGroups: [{ id: "g1", name: "Web", connectionIds: ["conn-a", "conn-b"] }],
    });
    useAppStore.setState({ workflows: [workflow("w1", [cmd("hold"), cmd("after")])] });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let holding = 0;
    registerTerminalInputInjector(async (tabId, data) => {
      injected.push({ tabId, data });
      if (data === "hold\n") {
        holding += 1;
        await gate;
      }
      return true;
    });
    const loading = vi.spyOn(toast, "loading");

    const done = executeScheduledRun(
      fire({ targets: { kind: "broadcast-group", groupId: "g1" } }),
      store
    );
    await vi.waitFor(() => expect(holding).toBe(2));
    const shown = loading.mock.calls.find(([title]) => title === "Scheduled run “Health”");
    expect(shown?.[1]?.cancel?.label).toBe("Hide");
    expect(shown?.[1]?.action?.label).toBe("Stop");
    shown?.[1]?.action?.onClick();
    release();
    const report = await done;

    // Neither terminal got its second step: the unattended typing stopped.
    expect(injected.filter((i) => i.data === "after\n")).toEqual([]);
    expect(report.outcome).not.toBe("completed");
    const statuses = vi.mocked(apiRecordWorkflowRun).mock.calls.map(([r]) => r.status);
    expect(statuses).toEqual(["cancelled", "cancelled"]);
  });

  it("skips with a reason when no target connection is connected here", async () => {
    useAppStore.setState({ workflows: [workflow("w1", [cmd("uptime")])] });

    const report = await executeScheduledRun(
      fire({ targets: { kind: "connections", connectionIds: ["conn-offline"] } }),
      store
    );

    expect(report.outcome).toBe("skipped");
    const connects = await executeScheduledRun(
      fire({
        connectWindow: "another",
        targets: { kind: "connections", connectionIds: ["conn-offline"] },
      }),
      store
    );
    expect(connects.message).toBe("None of its connections was open");
    expect(report.message).toMatch(/^None of its connections was open, and .* skip closed ones$/);
    expect(injected).toEqual([]);
  });

  it("skips when the automation or the broadcast group no longer exists", async () => {
    expect((await executeScheduledRun(fire(), store)).message).toMatch(/automation no longer/);
    useAppStore.setState({ workflows: [workflow("w1", [cmd("x")])] });
    const missingGroup = await executeScheduledRun(
      fire({ targets: { kind: "broadcast-group", groupId: "gone" } }),
      store
    );
    expect(missingGroup.message).toMatch(/group no longer/);
    expect(injected).toEqual([]);
  });

  it("never prompts: a required parameter without a default skips the run", async () => {
    useAppStore.setState({
      workflows: [
        {
          ...workflow("w1", [cmd("deploy ${env}")]),
          parameters: [{ name: "env", type: "string", required: true }],
        },
      ],
    });

    const report = await executeScheduledRun(fire(), store);

    expect(report.outcome).toBe("skipped");
    expect(report.message).toMatch(/env/);
    expect(useAppStore.getState().workflowParamPrompt).toBeNull();
    expect(injected).toEqual([]);
  });

  it("uses parameter defaults when present", async () => {
    useAppStore.setState({
      workflows: [
        {
          ...workflow("w1", [cmd("deploy ${env}")]),
          parameters: [{ name: "env", type: "string", required: true, default: "staging" }],
        },
      ],
    });

    await executeScheduledRun(fire(), store);

    expect(injected).toEqual([{ tabId: "tab-a", data: "deploy staging\n" }]);
  });

  it("never prompts: an un-allowlisted local program is refused and the run fails", async () => {
    // Experimental on, so it is the allowlist (a separate control) that refuses.
    seedSettings({
      experimentalFeaturesEnabled: true,
      workflowLocalProcessEnabled: true,
      workflowLocalProcessAllowlist: [],
    });
    useAppStore.setState({
      workflows: [workflow("w1", [{ kind: "run-local-process", program: "curl", args: [] }])],
    });

    const report = await executeScheduledRun(fire(), store);

    expect(report.outcome).toBe("failed");
    expect(report.message).toContain('"curl" (/bin/curl) is not an allowed program');
    expect(useAppStore.getState().localProcessPrompt).toBeNull();
    expect(invokeRunLocalProcess).not.toHaveBeenCalled();
  });

  describe("an automation that can run a local process (#5818)", () => {
    const lp = lpStep;
    const typed = typedStep;
    const automation = auto;
    const condition = { left: "a", op: "eq", right: "a" } as const;
    const call = (automationId: string): AutomationStep => ({
      kind: "run-automation",
      automationId,
    });
    const libraries: [string, Automation[]][] = [
      ["directly", [automation("w1", [typed, lp])]],
      [
        "in a conditional branch",
        [automation("w1", [typed, { kind: "conditional", condition, then: [lp] }])],
      ],
      [
        "in an else branch inside a loop",
        [
          automation("w1", [
            typed,
            {
              kind: "loop",
              loop: { kind: "count", count: 1 },
              body: [{ kind: "conditional", condition, then: [], else: [lp] }],
            },
          ]),
        ],
      ],
      [
        "through run-automation, two levels deep",
        [
          automation("w1", [typed, call("mid")]),
          automation("mid", [call("leaf")]),
          automation("leaf", [lp]),
        ],
      ],
    ];
    /** Everything else allows the program: only the switch decides. */
    const allowProgram = (experimentalFeaturesEnabled?: boolean) =>
      seedSettings({
        experimentalFeaturesEnabled,
        workflowLocalProcessEnabled: true,
        workflowLocalProcessAllowlist: ["make"],
      });

    it.each(libraries)("is refused before anything runs: %s", async (_name, library) => {
      for (const off of [undefined, false]) {
        allowProgram(off);
        useAppStore.setState(automationLibraryState(library));
        const report = await executeScheduledRun(fire(), store);
        expect(report).toEqual({
          outcome: "skipped",
          message: LOCAL_PROCESS_REASON,
          targetsRun: 0,
        });
      }
      expect(injected).toEqual([]);
      expect(invokeRunLocalProcess).not.toHaveBeenCalled();
      // The attempt says why; the run history must not claim that anything ran.
      expect(useAppStore.getState().automationRuns).toEqual([]);
      expect(recordedRuns).toEqual([]);
    });

    it("is refused before a missing target is connected", async () => {
      allowProgram(false);
      useAppStore.setState(automationLibraryState(libraries[0][1]));
      const connectMissing = vi.fn();
      const report = await executeScheduledRun(
        fire({ targets: { kind: "connections", connectionIds: ["conn-offline"] } }),
        store,
        { connectMissing }
      );
      expect(report.message).toBe(LOCAL_PROCESS_REASON);
      expect(connectMissing).not.toHaveBeenCalled();
    });

    it("types and records nothing when the switch goes off while a target connects", async () => {
      allowProgram(true);
      useAppStore.setState(automationLibraryState(libraries[0][1]));
      const connectMissing = vi.fn(async () => {
        allowProgram(false);
        return { status: "refused" as const, reason: "needs a password" };
      });
      // conn-a is connected here; only conn-b2 is connected unattended first.
      seedConnectionsRegion({
        connections: [{ id: "conn-b2", name: "b2", config: {} as never, folderId: null }],
      });
      const report = await executeScheduledRun(
        fire({ targets: { kind: "connections", connectionIds: ["conn-a", "conn-b2"] } }),
        store,
        { connectMissing }
      );
      expect(connectMissing).toHaveBeenCalledTimes(1);
      expect(report).toEqual({ outcome: "skipped", message: LOCAL_PROCESS_REASON, targetsRun: 0 });
      expect(injected).toEqual([]);
      expect(recordedRuns).toEqual([]);
      expect(useAppStore.getState().automationRuns).toEqual([]);
    });

    it.each([libraries[0], libraries[1], libraries[3]])(
      "runs as before with experimental features on: %s",
      async (_name, library) => {
        allowProgram(true);
        useAppStore.setState(automationLibraryState(library));
        const report = await executeScheduledRun(fire(), store);
        expect(report).toMatchObject({ outcome: "completed", targetsRun: 1 });
        expect(invokeRunLocalProcess).toHaveBeenCalledTimes(1);
        expect(invokeRunLocalProcess.mock.calls[0][0]).toMatchObject({ program: "make" });
      }
    );

    it("is refused at the spawn when the switch is turned off while it runs", async () => {
      allowProgram(true);
      registerTerminalInputInjector(async (tabId, data) => {
        injected.push({ tabId, data });
        allowProgram(false);
        return true;
      });
      useAppStore.setState(automationLibraryState(libraries[0][1]));
      const report = await executeScheduledRun(fire(), store);
      expect(report.outcome).toBe("failed");
      expect(injected).toHaveLength(1);
      expect(invokeRunLocalProcess).not.toHaveBeenCalled();
    });

    it("still schedules automations without the step while the switch is off", async () => {
      allowProgram(false);
      useAppStore.setState(
        automationLibraryState([automation("w1", [call("w2")]), automation("w2", [typed])])
      );
      expect((await executeScheduledRun(fire(), store)).outcome).toBe("completed");
    });
  });

  it("does not supersede a run already in progress in this window", async () => {
    useAppStore.setState({
      workflows: [
        workflow("w1", [cmd("uptime")]),
        workflow("slow", [{ kind: "wait", delayMs: 60 }, cmd("done")]),
      ],
    });
    const manual = useAppStore.getState().runWorkflow("slow", { targetTabId: "tab-b" });
    await vi.waitFor(() => expect(activeWorkflowRunCount()).toBe(1));

    const report = await executeScheduledRun(fire(), store);

    expect(report.outcome).toBe("skipped");
    expect(report.message).toMatch(/was running/);
    await manual;
    // The user's run was not cancelled.
    expect(injected).toEqual([{ tabId: "tab-b", data: "done\n" }]);
  });

  it("two schedules firing together never both run", async () => {
    useAppStore.setState({
      workflows: [workflow("w1", [{ kind: "wait", delayMs: 30 }, cmd("a")])],
    });

    const [first, second] = await Promise.all([
      executeScheduledRun(fire(), store),
      executeScheduledRun(fire({ token: "tok-2", scheduleId: "sch-2" }), store),
    ]);

    expect(first.outcome).toBe("completed");
    expect(second.outcome).toBe("skipped");
    expect(second.message).toMatch(/another scheduled run/);
    expect(injected).toEqual([{ tabId: "tab-a", data: "a\n" }]);
  });

  it("runs a stored automation the schedule names by id (#5818)", async () => {
    useAppStore.setState(
      automationLibraryState([
        {
          id: "auto-1",
          name: "Disk",
          tags: [],
          steps: [{ kind: "send-command", command: "df -h" }],
          triggers: [],
          createdAt: "",
          updatedAt: "",
        },
        {
          id: "auto-2",
          name: "Typed",
          tags: [],
          steps: [{ kind: "type-keys", chunks: [{ data: "id\n", delayMs: 0 }], timing: "instant" }],
          triggers: [],
          createdAt: "",
          updatedAt: "",
        },
      ])
    );

    const command = await executeScheduledRun(
      fire({ action: { kind: "automation", automationId: "auto-1" } }),
      store
    );
    expect(command).toMatchObject({ outcome: "completed", targetsRun: 1 });
    expect(command.runIds).toHaveLength(1);

    const typed = await executeScheduledRun(
      fire({ token: "tok-2", action: { kind: "automation", automationId: "auto-2" } }),
      store
    );
    expect(typed).toMatchObject({ outcome: "completed", targetsRun: 1 });
    expect(typed.runIds).toHaveLength(1);
    expect(injected.map((i) => i.data)).toEqual(["df -h\n", "id\n"]);
  });

  it("skips an unresolved macro action whose id is a workflow's now (#5818)", async () => {
    useAppStore.setState(
      automationLibraryState([
        {
          id: "shared",
          name: "Wipe",
          tags: [],
          steps: [{ kind: "send-command", command: "reboot" }],
          triggers: [],
          createdAt: "",
          updatedAt: "",
          legacy: { from: "workflow", version: 3 },
        },
      ])
    );
    const report = await executeScheduledRun(
      fire({ action: { kind: "automation", automationId: "shared", legacySource: "macro" } }),
      store
    );
    expect(report).toMatchObject({
      outcome: "skipped",
      message: "The automation no longer exists",
    });
    expect(injected).toEqual([]);
  });

  it("plays a scheduled macro into the target terminals", async () => {
    const macro: Macro = {
      id: "m1",
      name: "Ping",
      tags: [],
      steps: [{ data: "ping -c1 host\n", delayMs: 0 }],
      createdAt: "",
      updatedAt: "",
    };
    useAppStore.setState({ macros: [macro] });

    const report = await executeScheduledRun(
      fire({ action: { kind: "automation", automationId: "m1" } }),
      store
    );

    expect(report).toEqual({
      outcome: "completed",
      targetsRun: 1,
      runIds: [expect.any(String)],
    });
    expect(injected).toEqual([{ tabId: "tab-a", data: "ping -c1 host\n" }]);
    // The attempt links the scheduled playback's run-history record (#3543).
    await vi.waitFor(() =>
      expect(recordedMacroRuns.some((r) => r.id === report.runIds?.[0])).toBe(true)
    );
    const recorded = recordedMacroRuns.find((r) => r.id === report.runIds?.[0]);
    expect(recorded).toMatchObject({ origin: "scheduled", targetLabels: ["tab-a"] });
  });

  describe("a typed automation on several terminals (#5818)", () => {
    const both = {
      targets: { kind: "connections" as const, connectionIds: ["conn-a", "conn-b"] },
      action: { kind: "automation" as const, automationId: "t1" },
    };
    beforeEach(() => {
      recordedMacroRuns.length = 0;
      useAppStore.setState(
        automationLibraryState([
          {
            id: "t1",
            name: "Typed",
            tags: [],
            steps: [
              { kind: "type-keys", chunks: [{ data: "id\n", delayMs: 0 }], timing: "instant" },
            ],
            triggers: [],
            createdAt: "",
            updatedAt: "",
          },
        ])
      );
    });

    it("links every terminal's record, not just the first", async () => {
      const report = await executeScheduledRun(fire(both), store);
      expect(report).toMatchObject({ outcome: "completed", targetsRun: 2 });
      await vi.waitFor(() => expect(recordedMacroRuns).toHaveLength(2));
      expect([...report.runIds!].sort()).toEqual(recordedMacroRuns.map((r) => r.id).sort());
      expect(recordedMacroRuns.map((r) => r.origin)).toEqual(["scheduled", "scheduled"]);
    });

    it("fails the attempt when one terminal drops, still linking both records", async () => {
      registerTerminalInputInjector(async (tabId) => tabId !== "tab-b");
      const report = await executeScheduledRun(fire(both), store);
      expect(report).toMatchObject({ outcome: "failed", targetsRun: 2 });
      expect(report.runIds).toHaveLength(2);
      await vi.waitFor(() => expect(recordedMacroRuns).toHaveLength(2));
      // The same words as the run's own record in the History.
      const broken = recordedMacroRuns.find((r) => r.status === "failed")!;
      expect(report.message).toBe(`${broken.targetLabels![0]}: ${broken.error}`);
      expect(recordedMacroRuns.map((r) => r.status).sort()).toEqual(["completed", "failed"]);
    });

    it("links no record when the playback did not start", async () => {
      useAppStore.setState({ playMacro: () => Promise.resolve(null) });
      const report = await executeScheduledRun(fire(both), store);
      expect(report).toMatchObject({ outcome: "skipped", targetsRun: 0 });
      expect(report.runIds).toBeUndefined();
    });
  });

  describe("a target whose session disconnected (#4012)", () => {
    beforeEach(async () => {
      await ensureSessionSubscribed();
      // The target's tab stays open, but its session has ended.
      sessionHarness.transport.setSession("tab-a", disconnected("unexpected"));
    });

    it("skips a scheduled workflow and types into no other tab", async () => {
      useAppStore.setState({ workflows: [workflow("w1", [cmd("uptime")])] });

      const report = await executeScheduledRun(fire(), store);

      expect(report).toEqual({
        outcome: "skipped",
        message: "None of its connections was open, and the schedule is set to skip closed ones",
        targetsRun: 0,
      });
      expect(injected).toEqual([]);
      expect(apiRecordWorkflowRun).not.toHaveBeenCalled();
    });

    it("skips a scheduled macro and types into no other tab", async () => {
      useAppStore.setState({
        macros: [
          {
            id: "m1",
            name: "Ping",
            tags: [],
            steps: [{ data: "x\n", delayMs: 0 }],
            createdAt: "",
            updatedAt: "",
          },
        ],
      });

      const report = await executeScheduledRun(
        fire({ action: { kind: "automation", automationId: "m1" } }),
        store
      );

      expect(report.outcome).toBe("skipped");
      expect(report.message).toMatch(/^None of its connections was open, and .* skip closed ones$/);
      expect(injected).toEqual([]);
    });

    it("runs again on the next fire once the session is back", async () => {
      useAppStore.setState({ workflows: [workflow("w1", [cmd("uptime")])] });
      expect((await executeScheduledRun(fire(), store)).outcome).toBe("skipped");

      sessionHarness.transport.setSession("tab-a", connected());
      const report = await executeScheduledRun(fire({ token: "tok-2" }), store);

      expect(report).toMatchObject({ outcome: "completed", targetsRun: 1 });
      expect(injected).toEqual([{ tabId: "tab-a", data: "uptime\n" }]);
    });
  });
});
