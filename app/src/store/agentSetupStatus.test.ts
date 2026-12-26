import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { isSetupOutcome, setupPhaseAfterStep, useAgentSetupStatus } from "./agentSetupStatus";

describe("agentSetupStatus (#5906)", () => {
  beforeEach(() => useAgentSetupStatus.setState({ phases: {}, failures: {}, tabs: {} }));

  it.each([
    ["connect", "installing"],
    ["upload", "installing"],
    ["install", "installing"],
    ["sent", "installing"],
    ["done", "installed"],
    ["installed", "installed"],
    ["unknown", "unknown"],
    // A failure stays on the row until the user acts (#9168).
    ["failed", "failed"],
    ["error", "failed"],
    ["cancelled", null],
    // A POSIX setup that ended without installing (live product run, #5518).
    ["ended", null],
  ])("step %s leaves the agent %s", (step, phase) => {
    expect(setupPhaseAfterStep(step)).toBe(phase);
  });

  it.each([
    ["done", true],
    ["installed", true],
    ["error", true],
    ["failed", true],
    ["cancelled", true],
    ["unknown", true],
    ["ended", true],
    ["sent", false],
    ["connect", false],
    ["upload", false],
  ])("step %s is a setup outcome: %s (#8520)", (step, outcome) => {
    expect(isSetupOutcome(step)).toBe(outcome);
  });

  it("tracks one agent's setup from start to success", () => {
    const s = useAgentSetupStatus.getState();
    s.markInstalling("a");
    expect(useAgentSetupStatus.getState().phases).toEqual({ a: "installing" });
    s.applyProgress("a", "upload");
    expect(useAgentSetupStatus.getState().phases).toEqual({ a: "installing" });
    s.applyProgress("a", "done");
    expect(useAgentSetupStatus.getState().phases).toEqual({ a: "installed" });
  });

  it("drops the agent on a cancelled setup and on clear", () => {
    const s = useAgentSetupStatus.getState();
    s.markInstalling("b");
    s.applyProgress("b", "cancelled");
    expect(useAgentSetupStatus.getState().phases).toEqual({});
    s.applyProgress("c", "done");
    s.clear("c");
    expect(useAgentSetupStatus.getState().phases).toEqual({});
  });

  it("keeps the same map when nothing changes", () => {
    const s = useAgentSetupStatus.getState();
    s.markInstalling("a");
    const before = useAgentSetupStatus.getState().phases;
    s.markInstalling("a");
    s.clear("zzz");
    expect(useAgentSetupStatus.getState().phases).toBe(before);
  });
});

describe("agentSetupStatus setup tabs (#5865)", () => {
  beforeEach(() => useAgentSetupStatus.setState({ phases: {}, tabs: {} }));

  const register = (tabId: string, agentId: string, reportsExit = true) =>
    useAgentSetupStatus
      .getState()
      .registerSetupTab(tabId, { agentId, agentName: agentId, reportsExit });
  const progress = (tabId: string) => useAgentSetupStatus.getState().tabs[tabId]?.progress;

  it("a registered tab runs until an event says otherwise", () => {
    register("t1", "a");
    expect(progress("t1")).toEqual({ kind: "running" });
    useAgentSetupStatus.getState().applyProgress("a", "upload", "Uploading…");
    expect(progress("t1")).toEqual({ kind: "running" });
  });

  it("a POSIX run stays running on 'done': the script's exit tells the outcome", () => {
    register("t1", "a");
    useAgentSetupStatus.getState().applyProgress("a", "done", "Setup script started in terminal");
    expect(progress("t1")).toEqual({ kind: "running" });
  });

  it.each([
    ["installed", { kind: "installed" }, { a: "installed" }],
    ["failed", { kind: "failed", message: "why" }, { a: "failed" }],
    ["unknown", { kind: "unknown", message: "why" }, { a: "unknown" }],
  ])("a Windows run's '%s' is its tab's and the agent's outcome (#5992)", (step, want, phases) => {
    register("t1", "a", false);
    const s = useAgentSetupStatus.getState();
    s.applyProgress("a", "sent", "Install commands sent");
    expect(progress("t1")).toEqual({ kind: "running" });
    expect(useAgentSetupStatus.getState().phases).toEqual({ a: "installing" });
    s.applyProgress("a", step, "why");
    expect(progress("t1")).toEqual(want);
    expect(useAgentSetupStatus.getState().phases).toEqual(phases);
  });

  it("an earlier run's late outcome reaches neither a newer run's tab nor the row", () => {
    const s = useAgentSetupStatus.getState();
    s.registerSetupTab("t1", {
      agentId: "a",
      agentName: "a",
      sessionId: "s1",
      reportsExit: false,
    });
    s.registerSetupTab("t2", {
      agentId: "a",
      agentName: "a",
      sessionId: "s2",
      reportsExit: false,
    });
    s.markInstalling("a");
    s.applyProgress("a", "installed", "Agent installed", "s1");
    expect(progress("t1")).toEqual({ kind: "installed" });
    expect(progress("t2")).toEqual({ kind: "running" });
    expect(useAgentSetupStatus.getState().phases).toEqual({ a: "installing" });
    s.applyProgress("a", "failed", "no", "s2");
    expect(progress("t2")).toEqual({ kind: "failed", message: "no" });
    // The newest run's failure stays on the row (#9168).
    expect(useAgentSetupStatus.getState().phases).toEqual({ a: "failed" });
  });

  it("an error or a cancel ends the run, and a repeated or late event changes nothing", () => {
    register("t1", "a");
    register("t2", "b");
    const s = useAgentSetupStatus.getState();
    s.applyProgress("a", "error", "SFTP connection failed");
    s.applyProgress("b", "cancelled", "Setup cancelled");
    const after = useAgentSetupStatus.getState().tabs;
    expect(progress("t1")).toEqual({ kind: "failed", message: "SFTP connection failed" });
    expect(progress("t2")).toEqual({ kind: "cancelled" });
    // The dialog and the app-wide listener both fold each event.
    s.applyProgress("a", "error", "SFTP connection failed");
    s.applyProgress("b", "done", "late");
    expect(useAgentSetupStatus.getState().tabs).toBe(after);
  });

  it("only the agent's own tabs move", () => {
    register("t1", "a");
    register("t2", "b");
    useAgentSetupStatus.getState().applyProgress("a", "error", "boom");
    expect(progress("t2")).toEqual({ kind: "running" });
  });

  it("dismissing hides the tab's strip once", () => {
    register("t1", "a");
    const s = useAgentSetupStatus.getState();
    s.dismissSetupTab("t1");
    expect(useAgentSetupStatus.getState().tabs.t1.dismissed).toBe(true);
    const after = useAgentSetupStatus.getState().tabs;
    s.dismissSetupTab("t1");
    s.dismissSetupTab("unknown");
    expect(useAgentSetupStatus.getState().tabs).toBe(after);
  });
});

describe("agentSetupStatus install clock (#6692)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    useAgentSetupStatus.setState({ phases: {}, tabs: {}, installingSince: {}, lastActivityAt: {} });
  });
  afterEach(() => vi.useRealTimers());

  it("starts the clock once and counts each step as activity", () => {
    const s = useAgentSetupStatus.getState();
    s.markInstalling("a");
    vi.setSystemTime(1_030_000);
    s.applyProgress("a", "upload");
    vi.setSystemTime(1_045_000);
    s.applyProgress("a", "sent");
    const state = useAgentSetupStatus.getState();
    expect(state.installingSince).toEqual({ a: 1_000_000 });
    expect(state.lastActivityAt).toEqual({ a: 1_045_000 });
  });

  it("drops the clock when the setup ends, and restarts it for a new run", () => {
    const s = useAgentSetupStatus.getState();
    s.markInstalling("a");
    s.applyProgress("a", "done");
    expect(useAgentSetupStatus.getState().installingSince).toEqual({});
    expect(useAgentSetupStatus.getState().lastActivityAt).toEqual({});
    vi.setSystemTime(2_000_000);
    s.markInstalling("a");
    expect(useAgentSetupStatus.getState().installingSince).toEqual({ a: 2_000_000 });
    s.clear("a");
    expect(useAgentSetupStatus.getState().installingSince).toEqual({});
  });

  it("stopSetup forgets the phase and marks the agent's running tabs cancelled", () => {
    const s = useAgentSetupStatus.getState();
    s.registerSetupTab("tab-a", { agentId: "a", agentName: "A", reportsExit: true });
    s.registerSetupTab("tab-b", { agentId: "b", agentName: "B", reportsExit: true });
    s.markInstalling("a");
    s.markInstalling("b");
    s.stopSetup("a");
    const state = useAgentSetupStatus.getState();
    expect(state.phases).toEqual({ b: "installing" });
    expect(state.installingSince).toEqual({ b: 1_000_000 });
    expect(state.tabs["tab-a"].progress).toEqual({ kind: "cancelled" });
    expect(state.tabs["tab-b"].progress).toEqual({ kind: "running" });
  });
});

describe("agentSetupStatus failure kind (#7881)", () => {
  beforeEach(() => useAgentSetupStatus.setState({ phases: {}, tabs: {}, lastFailureKind: {} }));

  it("a failed tab keeps the backend's failure kind", () => {
    const s = useAgentSetupStatus.getState();
    s.registerSetupTab("t1", { agentId: "a", agentName: "a", reportsExit: true });
    s.applyProgress("a", "error", "HTTP 404", undefined, "notPublished");
    expect(useAgentSetupStatus.getState().tabs.t1.progress).toEqual({
      kind: "failed",
      message: "HTTP 404",
      failureKind: "notPublished",
    });
  });

  it("remembers the agent's last failure kind until its next setup starts", () => {
    const s = useAgentSetupStatus.getState();
    s.markInstalling("a");
    s.applyProgress("a", "error", "HTTP 404", undefined, "downloadFailed");
    expect(useAgentSetupStatus.getState().lastFailureKind).toEqual({ a: "downloadFailed" });
    // An in-flight step or another agent's failure leaves it alone.
    s.applyProgress("b", "error", "no", undefined, "unreachable");
    expect(useAgentSetupStatus.getState().lastFailureKind.a).toBe("downloadFailed");
    s.markInstalling("a");
    expect(useAgentSetupStatus.getState().lastFailureKind.a).toBeUndefined();
  });

  it("a failure without a kind forgets the earlier one", () => {
    const s = useAgentSetupStatus.getState();
    s.applyProgress("a", "error", "HTTP 404", undefined, "notPublished");
    s.applyProgress("a", "failed", "the agent does not run");
    expect(useAgentSetupStatus.getState().lastFailureKind.a).toBeUndefined();
  });
});

describe("a failed setup (#9168)", () => {
  beforeEach(() => useAgentSetupStatus.setState({ phases: {}, failures: {}, tabs: {} }));

  it("keeps the failure and why, until the next setup starts", () => {
    const s = useAgentSetupStatus.getState();
    s.markInstalling("a");
    s.applyProgress("a", "error", "HTTP 404 for the agent build", null, "notPublished");
    let state = useAgentSetupStatus.getState();
    expect(state.phases).toEqual({ a: "failed" });
    expect(state.failures).toEqual({
      a: { message: "HTTP 404 for the agent build", failureKind: "notPublished" },
    });
    s.markInstalling("a");
    state = useAgentSetupStatus.getState();
    expect(state.phases).toEqual({ a: "installing" });
    expect(state.failures).toEqual({});
  });

  it("a successful retry clears it", () => {
    const s = useAgentSetupStatus.getState();
    s.applyProgress("a", "failed", "boom");
    expect(useAgentSetupStatus.getState().failures).toEqual({ a: { message: "boom" } });
    s.applyProgress("a", "connect");
    s.applyProgress("a", "installed");
    const state = useAgentSetupStatus.getState();
    expect(state.phases).toEqual({ a: "installed" });
    expect(state.failures).toEqual({});
  });

  it("a connect attempt (clear) and a cancel forget it", () => {
    const s = useAgentSetupStatus.getState();
    s.applyProgress("a", "error", "boom");
    s.applyProgress("b", "error", "boom");
    s.clear("a");
    s.stopSetup("b");
    const state = useAgentSetupStatus.getState();
    expect(state.phases).toEqual({});
    expect(state.failures).toEqual({});
  });

  it("is session-only: a restarted app starts without it", () => {
    useAgentSetupStatus.getState().applyProgress("a", "error", "boom");
    // A restart builds the store from its initial state; nothing is persisted.
    const initial = useAgentSetupStatus.getInitialState();
    expect(initial.phases).toEqual({});
    expect(initial.failures).toEqual({});
  });
});
