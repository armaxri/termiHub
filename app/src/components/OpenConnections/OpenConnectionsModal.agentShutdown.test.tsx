/**
 * Tests for the two teardown intents on a connected agent row in the Open
 * Connections panel (#1277, follow-up to #1237). Each connected agent exposes
 * both Disconnect (drop the link, background sessions keep running) →
 * disconnectRemoteAgent, and Shut down agent… → the shared confirm (#7123), then
 * shutdownRemoteAgent, whose toast says which background sessions keep running.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import type { RemoteAgentDefinition } from "@/types/connection";

const toastSuccess = vi.fn();
const toastError = vi.fn();

vi.mock("@/services/api", () => ({
  listSessionOwners: vi.fn(() => Promise.resolve({})),
  focusWindow: vi.fn(() => Promise.resolve()),
  listLocalSessions: vi.fn(() => Promise.resolve([])),
  listAgentSessions: vi.fn(() => Promise.resolve([])),
  closeTerminal: vi.fn(() => Promise.resolve()),
  closeAgentSession: vi.fn(() => Promise.resolve()),
  cancelConnecting: vi.fn(() => Promise.resolve(true)),
  cancelConnectAgent: vi.fn(() => Promise.resolve(true)),
  pruneDeadAgents: vi.fn(() => Promise.resolve([])),
  xServerStatus: vi.fn(() =>
    Promise.resolve({ state: "absent", platform: "linux", managed: false, sessionCount: 0 })
  ),
  xServerStop: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorStopAll: vi.fn(() => Promise.resolve()),
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      success: (...args: unknown[]) => toastSuccess(...args),
      error: (m: string) => toastError(m),
      failure: (f: { title: string }) => toastError(f.title),
    },
  };
});

import { OpenConnectionsModal } from "./OpenConnectionsModal";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";

function agent(id: string, name: string): RemoteAgentDefinition {
  return {
    id,
    name,
    type: "remote-agent",
    connectionState: "connected",
    isExpanded: false,
    config: {
      host: "h",
      port: 22,
      username: "u",
      authMethod: "password",
    },
  } as unknown as RemoteAgentDefinition;
}

/** Flush pending microtasks so async click handlers settle. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Click the confirm button of the currently-open confirmation dialog. */
async function confirmDialog(): Promise<void> {
  const btn = document.querySelector('[data-testid="confirm-dialog-confirm"]') as HTMLButtonElement;
  if (!btn) throw new Error("no confirmation dialog is open");
  await act(async () => btn.click());
}

setupAgentsRegion();

describe("OpenConnectionsModal — agent Disconnect / Shut down agent intents", () => {
  let container: HTMLDivElement;
  let root: Root;
  const disconnectRemoteAgent = vi.fn((_id: string) => Promise.resolve());
  const shutdownRemoteAgent = vi.fn((_id: string) => Promise.resolve(0));

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    disconnectRemoteAgent.mockClear();
    disconnectRemoteAgent.mockResolvedValue(undefined);
    shutdownRemoteAgent.mockClear();
    shutdownRemoteAgent.mockResolvedValue(0);
    toastSuccess.mockClear();
    toastError.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderWithAgent(a: RemoteAgentDefinition) {
    useAppStore.setState({ disconnectRemoteAgent, shutdownRemoteAgent });
    seedAgentsRegion({ remoteAgents: [a] });
    act(() => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <OpenConnectionsModal open={true} onOpenChange={() => {}} />
        </TooltipProvider>
      );
    });
    await flushAsync();
  }

  function agentRow(): Element | undefined {
    return Array.from(document.querySelectorAll(".oc-row")).find((r) =>
      r.querySelector(".oc-row__title")?.textContent?.includes("build-box")
    );
  }

  it("exposes both Disconnect and Shut down agent actions on a connected agent row", async () => {
    await renderWithAgent(agent("a1", "build-box"));
    const row = agentRow();
    expect(row).toBeTruthy();
    expect(row?.querySelector('[data-testid="oc-agent-disconnect-a1"]')).toBeTruthy();
    expect(row?.querySelector('[data-testid="oc-agent-shutdown-a1"]')).toBeTruthy();
    // Custom actions replace the generic Kill — an agent row gains none (#5277).
    expect(row?.querySelector(".oc-row__kill")).toBeNull();
  });

  it("Disconnect invokes the detach path (disconnectRemoteAgent)", async () => {
    await renderWithAgent(agent("a1", "build-box"));
    const btn = agentRow()?.querySelector(
      '[data-testid="oc-agent-disconnect-a1"]'
    ) as HTMLButtonElement;
    await act(async () => btn.click());
    await flush();
    expect(disconnectRemoteAgent).toHaveBeenCalledWith("a1");
    expect(shutdownRemoteAgent).not.toHaveBeenCalled();
  });

  it("Shutdown opens a confirmation and only runs after the user confirms", async () => {
    await renderWithAgent(agent("a1", "build-box"));
    const btn = agentRow()?.querySelector(
      '[data-testid="oc-agent-shutdown-a1"]'
    ) as HTMLButtonElement;
    await act(async () => btn.click());
    // Nothing happens until the confirm dialog is accepted.
    expect(shutdownRemoteAgent).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="oc-agent-shutdown-a1-confirm"]')).toBeTruthy();

    await confirmDialog();
    await flush();
    expect(shutdownRemoteAgent).toHaveBeenCalledWith("a1");
  });

  it("labels the actions with plain verbs (#7123)", async () => {
    await renderWithAgent(agent("a1", "build-box"));
    const row = agentRow();
    expect(row?.querySelector('[data-testid="oc-agent-disconnect-a1"]')?.textContent).toBe(
      "Disconnect"
    );
    const shutdown = row?.querySelector('[data-testid="oc-agent-shutdown-a1"]');
    expect(shutdown?.textContent).toBe("Shut down agent…");
    expect(shutdown?.getAttribute("aria-label")).toBe("Shut down the agent on “build-box”");
  });

  it("the confirm is the shared one and says background sessions keep running", async () => {
    useAppStore.setState({
      persistentSessions: {
        "a1:def-1": {
          connectionId: "a1:def-1",
          sessionId: "s1",
          state: "running",
          attachedTabIds: [],
        },
      },
    });
    await renderWithAgent(agent("a1", "build-box"));
    const btn = agentRow()?.querySelector(
      '[data-testid="oc-agent-shutdown-a1"]'
    ) as HTMLButtonElement;
    await act(async () => btn.click());
    const dialog = document.querySelector('[data-testid="oc-agent-shutdown-a1-confirm"]');
    expect(dialog?.textContent).toContain("Shut down the agent on “build-box”?");
    expect(dialog?.textContent).toContain(
      "1 background session keeps running and reattaches when you connect again."
    );
    expect(dialog?.textContent).not.toContain("cannot be undone");

    await confirmDialog();
    await flush();
    expect(shutdownRemoteAgent).toHaveBeenCalledWith("a1");
    expect(toastSuccess).toHaveBeenCalledWith("Shut down the agent on “build-box”", {
      description: "1 background session keeps running.",
    });
    expect(disconnectRemoteAgent).not.toHaveBeenCalled();
  });

  it("raises no toast when nothing keeps running (the row already reads Not connected)", async () => {
    shutdownRemoteAgent.mockResolvedValueOnce(3);
    await renderWithAgent(agent("a1", "build-box"));
    const btn = agentRow()?.querySelector(
      '[data-testid="oc-agent-shutdown-a1"]'
    ) as HTMLButtonElement;
    await act(async () => btn.click());
    await confirmDialog();
    await flush();
    expect(shutdownRemoteAgent).toHaveBeenCalledWith("a1");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("a failed shutdown reports a failure naming the agent", async () => {
    shutdownRemoteAgent.mockRejectedValueOnce(new Error("agent hung"));
    await renderWithAgent(agent("a1", "build-box"));
    const btn = agentRow()?.querySelector(
      '[data-testid="oc-agent-shutdown-a1"]'
    ) as HTMLButtonElement;
    await act(async () => btn.click());
    await confirmDialog();
    await flush();
    expect(toastError).toHaveBeenCalledWith("Couldn't shut down the agent on “build-box”");
  });
});
