import { describe, it, expect, vi, beforeEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { useAppStore } from "@/store/appStore";
import { useAgentSetupProgressEvents } from "./useAgentSetupProgressEvents";
import {
  forgetBackgroundSetupToast,
  showBackgroundSetupToast,
} from "@/components/Sidebar/agentSetupToast";

type ProgressCallback = (
  agentId: string,
  step: string,
  message: string,
  sessionId?: string | null,
  detail?: { failureKind?: string; stepIndex?: number; stepTotal?: number }
) => void;
let progressCallback: ProgressCallback | null = null;

vi.mock("@/services/events", () => ({
  onAgentSetupProgress: vi.fn(async (cb: ProgressCallback) => {
    progressCallback = cb;
    return vi.fn();
  }),
}));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  failure: vi.fn(),
  info: vi.fn(),
  loading: vi.fn(),
  progress: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("@/components/ui", () => ({ toast: toastMock }));

function Probe(): null {
  useAgentSetupProgressEvents();
  return null;
}

describe("useAgentSetupProgressEvents (#5906)", () => {
  beforeEach(() => {
    progressCallback = null;
    useAgentSetupStatus.setState({ phases: {}, tabs: {} });
    // The setup's row is off screen: another sidebar view shows (#9169).
    useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false });
  });

  it("folds every agent's setup progress into its phase, app-wide", async () => {
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(<Probe />);
      await Promise.resolve();
    });
    act(() => progressCallback?.("a", "upload", "Uploading…"));
    expect(useAgentSetupStatus.getState().phases).toEqual({ a: "installing" });
    act(() => progressCallback?.("a", "done", "Agent installed"));
    expect(useAgentSetupStatus.getState().phases).toEqual({ a: "installed" });
    act(() => root.unmount());
  });

  it.each([
    ["installed", "success", "Agent installed on box"],
    [
      "failed",
      "failure",
      { title: "Couldn't set up the agent on “box”", reason: "why", quiet: false },
    ],
    ["unknown", "info", "Agent setup on box: outcome unknown. why"],
  ] as const)("announces a Windows setup's '%s' (#5992)", async (step, kind, text) => {
    vi.clearAllMocks();
    useAgentSetupStatus.getState().registerSetupTab("t1", {
      agentId: "a",
      agentName: "box",
      sessionId: "s1",
      reportsExit: false,
    });
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(<Probe />);
      await Promise.resolve();
    });
    act(() => progressCallback?.("a", "sent", "Install commands sent", "s1"));
    act(() => progressCallback?.("a", step, "why", "s1"));
    const calls = Object.entries(toastMock).flatMap(([k, fn]) =>
      fn.mock.calls.map((c) => [k, c[0]])
    );
    expect(calls).toEqual([[kind, text]]);
    act(() => root.unmount());
  });

  it("marks the agent's setup tab failed with the event's message (#5865)", async () => {
    useAgentSetupStatus
      .getState()
      .registerSetupTab("t1", { agentId: "a", agentName: "a", reportsExit: true });
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(<Probe />);
      await Promise.resolve();
    });
    act(() => progressCallback?.("a", "error", "Download failed"));
    expect(useAgentSetupStatus.getState().tabs.t1.progress).toEqual({
      kind: "failed",
      message: "Download failed",
    });
    act(() => root.unmount());
  });

  it("resolves a closed dialog's toast in place instead of a second one (#6721)", async () => {
    vi.clearAllMocks();
    forgetBackgroundSetupToast("a");
    useAgentSetupStatus.getState().registerSetupTab("t1", {
      agentId: "a",
      agentName: "box",
      sessionId: "s1",
      reportsExit: false,
    });
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(<Probe />);
      await Promise.resolve();
    });
    showBackgroundSetupToast("a", "box");
    act(() =>
      progressCallback?.("a", "upload", "Uploading…", "s1", { stepIndex: 3, stepTotal: 5 })
    );
    // Its progress toast says the step now (#9497).
    expect(toastMock.progress).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: "agent-setup-a",
        description: "Step 3 of 5 · Uploading the agent",
      })
    );
    act(() => progressCallback?.("a", "installed", "ok", "s1"));
    expect(toastMock.success).toHaveBeenCalledTimes(1);
    expect(toastMock.success).toHaveBeenCalledWith("Agent installed on box", {
      id: "agent-setup-a",
    });
    // The setup is still folded into the row's phase.
    expect(useAgentSetupStatus.getState().phases.a).toBe("installed");
    act(() => root.unmount());
  });

  it("carries the failure kind into the tab and a closed dialog's toast (#7881)", async () => {
    vi.clearAllMocks();
    forgetBackgroundSetupToast("a");
    useAgentSetupStatus
      .getState()
      .registerSetupTab("t1", { agentId: "a", agentName: "box", reportsExit: true });
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(<Probe />);
      await Promise.resolve();
    });
    showBackgroundSetupToast("a", "box");
    act(() => progressCallback?.("a", "error", "HTTP 404", null, { failureKind: "notPublished" }));
    expect(useAgentSetupStatus.getState().tabs.t1.progress).toEqual({
      kind: "failed",
      message: "HTTP 404",
      failureKind: "notPublished",
    });
    expect(toastMock.failure).toHaveBeenCalledTimes(1);
    expect(toastMock.failure.mock.calls[0][0]).toMatchObject({
      title: "Couldn't set up the agent on “box”",
      reason: "No agent build is published for this version",
      details: ["HTTP 404"],
    });
    act(() => root.unmount());
  });

  // #9169: a failure the agent's row already says on screen ("Setup failed",
  // with Set up again) is not said a second time in a toast; it is raised
  // quiet, so Recent notifications still keeps it (#9498).
  it("raises the failure quiet while the agent's row in Connections shows it (#9498)", async () => {
    vi.clearAllMocks();
    useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
    useAgentSetupStatus.getState().registerSetupTab("t1", {
      agentId: "a",
      agentName: "box",
      sessionId: "s1",
      reportsExit: false,
    });
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(<Probe />);
      await Promise.resolve();
    });
    act(() => progressCallback?.("a", "sent", "Install commands sent", "s1"));
    act(() => progressCallback?.("a", "failed", "why", "s1"));
    expect(useAgentSetupStatus.getState().phases.a).toBe("failed");
    expect(toastMock.failure).toHaveBeenCalledTimes(1);
    expect(toastMock.failure.mock.calls[0][0]).toMatchObject({
      title: "Couldn't set up the agent on “box”",
      quiet: true,
    });
    act(() => root.unmount());
  });

  it("raises a closed dialog's failure quiet under its toast id while the row shows (#9498)", async () => {
    vi.clearAllMocks();
    forgetBackgroundSetupToast("a");
    useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(<Probe />);
      await Promise.resolve();
    });
    showBackgroundSetupToast("a", "box");
    act(() => progressCallback?.("a", "failed", "HTTP 404", null, { failureKind: "notPublished" }));
    expect(toastMock.failure).toHaveBeenCalledTimes(1);
    expect(toastMock.failure.mock.calls[0][0]).toMatchObject({
      id: "agent-setup-a",
      details: ["HTTP 404"],
      quiet: true,
    });
    act(() => root.unmount());
  });
});
