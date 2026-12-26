/**
 * The off-row signs of a failed agent (#7128): what counts as failed, the
 * acknowledged marks, and the lost-agent toast raised only off-screen.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const failure = vi.fn((_f: unknown) => "toast-id");
const dismiss = vi.fn();
vi.mock("@/components/ui", () => ({
  toast: { failure: (f: unknown) => failure(f), dismiss: (id: unknown) => dismiss(id) },
}));

import { useAppStore } from "@/store/appStore";
import {
  agentLostToastId,
  failedAgents,
  isAgentFailed,
  noteAgentFailure,
  showRemoteAgent,
  useAgentFailures,
  type AgentFailureTransition,
} from "./agentAttention";
import { subscribeRemoteAgentReveal } from "./remoteAgentReveal";
import { useAgentRowRequests } from "./AgentNode/agentRowRequest";

const agent = (id: string, connectionState: string, lastError?: string) =>
  ({ id, connectionState, lastError }) as never;

const lost = (over: Partial<AgentFailureTransition> = {}): AgentFailureTransition => ({
  agentId: "a",
  name: "Build Box",
  previous: "reconnecting",
  next: "disconnected",
  error: "[thub-code:timeout] Connection timed out",
  userEnd: false,
  updatePending: false,
  ...over,
});

interface FailureArg {
  id: string;
  title: string;
  reason: unknown;
  action: { label: string; onClick: () => void; testId?: string };
  link?: { label: string; onClick: () => void; testId?: string };
}

beforeEach(() => {
  vi.clearAllMocks();
  useAgentFailures.setState({ dropped: [], seen: [] });
  useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false });
});

describe("which agents failed (#7128)", () => {
  it("is a reconnect that gave up or a drop, never a plain Not connected", () => {
    expect(isAgentFailed(agent("a", "disconnected", "timed out"), [])).toBe(true);
    expect(isAgentFailed(agent("b", "disconnected"), ["b"])).toBe(true);
    expect(isAgentFailed(agent("c", "disconnected"), [])).toBe(false);
    // Reconnecting or up again is not failed, whatever was left behind.
    expect(isAgentFailed(agent("d", "reconnecting", "old"), ["d"])).toBe(false);
    expect(
      failedAgents([agent("a", "disconnected", "x"), agent("c", "connected")], []).map(
        (a: { id: string }) => a.id
      )
    ).toEqual(["a"]);
  });

  it("is never a not-installed agent, whose row reads the neutral Offline (#8524)", () => {
    const missing = "[thub-code:agent_missing] not found";
    expect(isAgentFailed(agent("e", "disconnected", missing), [])).toBe(false);
    expect(isAgentFailed(agent("e", "disconnected", missing), ["e"])).toBe(false);
    expect(
      failedAgents(
        [agent("a", "disconnected", "timed out"), agent("e", "disconnected", missing)],
        []
      ).map((a: { id: string }) => a.id)
    ).toEqual(["a"]);
  });

  it("is never an agent a setup installs or just set up, as its row says (#8524)", () => {
    const down = agent("f", "disconnected", "timed out");
    expect(isAgentFailed(down, [], "installing")).toBe(false);
    expect(isAgentFailed(down, [], "installed")).toBe(false);
    expect(isAgentFailed(down, [], "unknown")).toBe(false);
    expect(failedAgents([down], [], { f: "installing" })).toEqual([]);
    expect(failedAgents([down], [], {})).toEqual([down]);
  });

  it("is an agent whose setup failed, as its row says Setup failed (#9168)", () => {
    // A never-connected agent: no stored error, no drop; only the setup failed.
    const idle = agent("g", "disconnected");
    expect(isAgentFailed(idle, [])).toBe(false);
    expect(isAgentFailed(idle, [], "failed")).toBe(true);
    expect(failedAgents([idle], [], { g: "failed" })).toEqual([idle]);
    // Up again, it is not failed, whatever the setup left behind.
    expect(isAgentFailed(agent("g", "connected"), [], "failed")).toBe(false);
  });
});

describe("the lost-agent toast (#7128)", () => {
  it("names the agent, offers Reconnect and links Show agent when Connections does not show (#9167)", () => {
    noteAgentFailure(lost());
    expect(useAgentFailures.getState().dropped).toEqual(["a"]);
    expect(failure).toHaveBeenCalledTimes(1);
    const arg = failure.mock.calls[0][0] as FailureArg;
    expect(arg.id).toBe(agentLostToastId("a"));
    expect(arg.title).toBe("Lost the connection to “Build Box”");
    expect(arg.reason).toBe("[thub-code:timeout] Connection timed out");
    // Reconnect, the step that usually helps, is the action; Show agent the link.
    expect(arg.action.label).toBe("Reconnect");
    expect(arg.action.testId).toBe("agent-lost-reconnect");
    expect(arg.link?.label).toBe("Show agent");
    expect(arg.link?.testId).toBe("agent-lost-show");

    const revealed: string[] = [];
    const stop = subscribeRemoteAgentReveal((id) => revealed.push(id));
    arg.link!.onClick();
    stop();
    expect(useAppStore.getState().sidebarView).toBe("connections");
    expect(revealed).toEqual(["a"]);
  });

  it("Reconnect shows the agent and asks its row to reconnect (#9167)", () => {
    noteAgentFailure(lost());
    const arg = failure.mock.calls[0][0] as FailureArg;
    const revealed: string[] = [];
    const stop = subscribeRemoteAgentReveal((id) => revealed.push(id));
    arg.action.onClick();
    stop();
    expect(revealed).toEqual(["a"]);
    expect(useAgentRowRequests.getState().pending).toMatchObject({
      agentId: "a",
      kind: "reconnect",
    });
  });

  it("marks a drop but stays quiet while Connections shows", () => {
    useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
    noteAgentFailure(lost({ previous: "connected", error: undefined }));
    expect(useAgentFailures.getState().dropped).toEqual(["a"]);
    expect(failure).not.toHaveBeenCalled();
  });

  it("never toasts a user end, a failed first connect or an update restart", () => {
    noteAgentFailure(lost({ userEnd: true }));
    noteAgentFailure(lost({ previous: "connecting" }));
    expect(useAgentFailures.getState().dropped).toEqual([]);
    noteAgentFailure(lost({ updatePending: true }));
    expect(failure).not.toHaveBeenCalled();
  });

  it("clears the mark and takes the toast down on a new connect", () => {
    noteAgentFailure(lost());
    noteAgentFailure(lost({ previous: "disconnected", next: "connecting" }));
    expect(useAgentFailures.getState().dropped).toEqual([]);
    expect(dismiss).toHaveBeenCalledWith(agentLostToastId("a"));
  });
});

describe("showing an agent (#7128)", () => {
  it("keeps an open Connections view open, and reveals once the sidebar listens", () => {
    useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
    showRemoteAgent("b");
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
    // Nobody listened yet: the request waits for the sidebar.
    const revealed: string[] = [];
    const stop = subscribeRemoteAgentReveal((id) => revealed.push(id));
    stop();
    expect(revealed).toEqual(["b"]);
  });
});
