import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { AgentUpdateWaiting } from "@/store/slices/agentsSlice";
import type { RemoteAgentDefinition } from "@/types/connection";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import {
  AGENT_UPDATE_APPLY_TIMEOUT_MS,
  agentUpdateProgressToastId,
  useAgentUpdateOutcome,
} from "./useAgentUpdateOutcome";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  loading: vi.fn(),
  failure: vi.fn(),
  dismiss: vi.fn(),
}));

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: toastMocks };
});

const AGENT_ID = "agent-1";
const TOAST_ID = agentUpdateProgressToastId(AGENT_ID);

function Probe(): null {
  useAgentUpdateOutcome();
  return null;
}

function agentOn(
  connectionState: RemoteAgentDefinition["connectionState"],
  agentVersion?: string
): void {
  act(() => {
    seedAgentsRegion({
      remoteAgents: [
        {
          id: AGENT_ID,
          name: "prod-box",
          connectionState,
          config: {},
          capabilities: agentVersion ? { agentVersion } : undefined,
        },
      ] as unknown as RemoteAgentDefinition[],
    });
  });
}

function wait(phase: AgentUpdateWaiting["phase"]): void {
  act(() => {
    useAppStore.getState().setAgentUpdateWaiting(AGENT_ID, {
      version: "0.4.0",
      fromVersion: "0.3.0",
      activeSessions: phase === "waiting" ? 2 : 0,
      phase,
    });
  });
}

let container: HTMLDivElement;
let root: Root;

setupAgentsRegion();

describe("useAgentUpdateOutcome (#7126)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAppStore.setState(useAppStore.getInitialState());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<Probe />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("resolves the progress toast once the agent is back on the new version", () => {
    agentOn("connected", "0.3.0");
    wait("applying");
    agentOn("disconnected");
    agentOn("connected", "0.4.0");
    expect(toastMocks.success).toHaveBeenCalledWith("Updated the agent on prod-box to v0.4.0.", {
      id: TOAST_ID,
    });
    expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]).toBeUndefined();
    expect(useAppStore.getState().agentUpdatesDismissed[AGENT_ID]).toBe(true);
  });

  it("says when a waiting update ran, whenever the last session closed", () => {
    agentOn("connected", "0.3.0");
    wait("waiting");
    expect(toastMocks.success).not.toHaveBeenCalled();
    agentOn("disconnected");
    agentOn("connected", "0.4.0");
    expect(toastMocks.success).toHaveBeenCalledTimes(1);
  });

  it("keeps a waiting update across a reconnect on the old version", () => {
    agentOn("connected", "0.3.0");
    wait("waiting");
    agentOn("disconnected");
    agentOn("connected", "0.3.0");
    expect(toastMocks.failure).not.toHaveBeenCalled();
    expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]?.phase).toBe("waiting");
  });

  it("reports a restart that came back on the old version as not updated", () => {
    agentOn("connected", "0.3.0");
    wait("applying");
    // Still connected before the restart: not a verdict yet.
    expect(toastMocks.failure).not.toHaveBeenCalled();
    agentOn("disconnected");
    agentOn("connected", "0.3.0");
    expect(toastMocks.failure).toHaveBeenCalledTimes(1);
    const raised = toastMocks.failure.mock.calls[0][0];
    expect(raised.id).toBe(TOAST_ID);
    expect(raised.title).toBe("Couldn't update the agent on “prod-box”");
    expect(raised.reason).toContain("v0.3.0 is running again");
    expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]).toBeUndefined();
    // The strip stops offering the version that did not start (#7882).
    expect(useAppStore.getState().agentUpdatesRefused[AGENT_ID]).toEqual({
      version: "0.4.0",
      kind: "rolledBack",
    });
  });

  // #9169: the strip under the agent's row says the rollback, with Set up
  // agent…; while it shows on screen, no toast repeats it. #9498: it is still
  // raised once, quiet, so Recent notifications keeps it.
  it.each([
    ["shows", "connections", true],
    ["is off screen", "services", false],
  ] as const)(
    "toasts a rollback only when the refused strip is off screen: it %s",
    (_label, sidebarView, quiet) => {
      act(() => {
        useAppStore.setState({ sidebarView, sidebarCollapsed: false });
        useAppStore.getState().setAgentUpdateAvailable(AGENT_ID, {
          currentVersion: "0.3.0",
          availableVersion: "0.4.0",
          staged: true,
        });
      });
      agentOn("connected", "0.3.0");
      wait("applying");
      agentOn("disconnected");
      agentOn("connected", "0.3.0");
      expect(useAppStore.getState().agentUpdatesRefused[AGENT_ID]?.kind).toBe("rolledBack");
      expect(toastMocks.failure).toHaveBeenCalledTimes(1);
      expect(toastMocks.failure.mock.calls[0][0]).toMatchObject({ id: TOAST_ID, quiet });
    }
  );

  it("gives up on a restart that never comes back", () => {
    agentOn("connected", "0.3.0");
    wait("applying");
    agentOn("disconnected");
    act(() => {
      vi.advanceTimersByTime(AGENT_UPDATE_APPLY_TIMEOUT_MS);
    });
    expect(toastMocks.info).toHaveBeenCalledWith(
      "The agent on prod-box has not come back yet.",
      expect.objectContaining({ id: TOAST_ID })
    );
    expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]).toBeUndefined();
  });
});
