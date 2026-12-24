import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { RemoteAgentDefinition } from "@/types/connection";
import { setNetworkToolRunLocation } from "@/services/networkApi";
import { useRunLocationStore } from "@/store/runLocationStore";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { NetworkToolRunLocation } from "./NetworkToolRunLocation";
import { runLocationReasonId } from "./useRunLocationReady";

// Replace the Radix-backed selector with a trivial harness so the wiring
// (backend call + optimistic store update + desktop-only gating) can be tested
// without driving Radix's portal/pointer machinery in jsdom.
vi.mock("@/components/RunLocationSelect", () => ({
  RunLocationSelect: ({
    value,
    agentAllowed,
    onChange,
    ...rest
  }: {
    value: { kind: string; agentId?: string };
    agentAllowed?: boolean;
    onChange: (loc: { kind: string; agentId?: string }) => void;
    "data-testid"?: string;
    "aria-label"?: string;
  }) => (
    <div
      data-testid={rest["data-testid"]}
      aria-label={rest["aria-label"]}
      data-agent-allowed={String(agentAllowed !== false)}
      data-value={value.kind === "agent" ? `agent:${value.agentId}` : "this"}
    >
      <button data-testid="pick-agent" onClick={() => onChange({ kind: "agent", agentId: "a1" })}>
        agent
      </button>
      <button data-testid="pick-this" onClick={() => onChange({ kind: "thisComputer" })}>
        this
      </button>
    </div>
  ),
}));

vi.mock("@/services/networkApi", () => ({
  setNetworkToolRunLocation: vi.fn(() => Promise.resolve()),
}));

const connectAgent = vi.fn((_agentId: string) => Promise.resolve());
vi.mock("@/hooks/useConnectAgent", () => ({
  useConnectAgent: () => connectAgent,
}));

const setNetworkToolTabRunLocation = vi.fn();
vi.mock("@/store/appStore", () => ({
  useAppStore: (select: (s: object) => unknown) => select({ setNetworkToolTabRunLocation }),
}));

function agent(
  id: string,
  name: string,
  connectionState: RemoteAgentDefinition["connectionState"] = "connected"
): RemoteAgentDefinition {
  return {
    id,
    name,
    config: {} as RemoteAgentDefinition["config"],
    agentSettings: {} as RemoteAgentDefinition["agentSettings"],
    isExpanded: false,
    connectionState,
  };
}

const byTestId = (testId: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => root.render(ui));
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

setupAgentsRegion();

describe("NetworkToolRunLocation", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    seedAgentsRegion({
      remoteAgents: [
        agent("a1", "build-server"),
        agent("a2", "lab-pi", "disconnected"),
        agent("a3", "edge", "reconnecting"),
      ],
    });
    useRunLocationStore.setState({ networkToolLocations: {} });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("routes a network tool to an agent and mirrors the choice (persistence)", async () => {
    render(<NetworkToolRunLocation tool="ping" />);
    const control = document.querySelector('[data-testid="network-runloc-ping"]') as HTMLElement;
    expect(control.getAttribute("data-agent-allowed")).toBe("true");
    expect(control.getAttribute("data-value")).toBe("this");

    act(() => {
      (document.querySelector('[data-testid="pick-agent"]') as HTMLButtonElement).click();
    });
    await flush();

    // Persisted on the backend under the tool's backend key…
    expect(setNetworkToolRunLocation).toHaveBeenCalledWith("ping", {
      kind: "agent",
      agentId: "a1",
    });
    // …and mirrored in the store, so the selector keeps showing the agent.
    expect(useRunLocationStore.getState().networkToolLocations.ping).toEqual({
      kind: "agent",
      agentId: "a1",
    });
    expect(
      (document.querySelector('[data-testid="network-runloc-ping"]') as HTMLElement).getAttribute(
        "data-value"
      )
    ).toBe("agent:a1");
  });

  it("maps the port scanner to its backend key", async () => {
    render(<NetworkToolRunLocation tool="port-scanner" />);
    act(() => {
      (document.querySelector('[data-testid="pick-agent"]') as HTMLButtonElement).click();
    });
    await flush();
    expect(setNetworkToolRunLocation).toHaveBeenCalledWith("port_scan", {
      kind: "agent",
      agentId: "a1",
    });
  });

  it.each([
    ["ping-sweep", "ping_sweep"],
    ["open-ports", "open_ports"],
  ] as const)(
    "offers an agent for %s and routes it under backend key %s",
    async (tool, backendKey) => {
      render(<NetworkToolRunLocation tool={tool} />);
      const control = document.querySelector(
        `[data-testid="network-runloc-${tool}"]`
      ) as HTMLElement;
      expect(control.getAttribute("data-agent-allowed")).toBe("true");
      // An agent-routable tool shows no "why not" reason.
      expect(document.querySelector(`[data-testid="network-runloc-reason-${tool}"]`)).toBeNull();
      expect(control.parentElement?.getAttribute("title")).toBeNull();

      act(() => {
        (document.querySelector('[data-testid="pick-agent"]') as HTMLButtonElement).click();
      });
      await flush();
      expect(setNetworkToolRunLocation).toHaveBeenCalledWith(backendKey, {
        kind: "agent",
        agentId: "a1",
      });
      expect(useRunLocationStore.getState().networkToolLocations[tool]).toEqual({
        kind: "agent",
        agentId: "a1",
      });
    }
  );

  it("rolls back the mirrored choice when the backend rejects it", async () => {
    (setNetworkToolRunLocation as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("agent unavailable")
    );
    render(<NetworkToolRunLocation tool="ping" />);
    act(() => {
      (document.querySelector('[data-testid="pick-agent"]') as HTMLButtonElement).click();
    });
    await flush();
    // The optimistic update is reverted to the This-computer default.
    expect(useRunLocationStore.getState().networkToolLocations.ping).toEqual({
      kind: "thisComputer",
    });
  });

  // A tab opened on an agent has a location of its own (#6878).
  describe("a tab with its own run location (#6878)", () => {
    it("shows the tab's location, not the tool's, marked as this tab's", () => {
      useRunLocationStore.setState({ networkToolLocations: {} });
      render(
        <NetworkToolRunLocation
          tool="ping"
          tabId="tab-1"
          tabLocation={{ kind: "agent", agentId: "a1" }}
        />
      );
      expect(byTestId("network-runloc-ping")?.getAttribute("data-value")).toBe("agent:a1");
      expect(byTestId("network-runloc-tab-only-ping")?.textContent).toBe("This tab only");
    });

    it("changes the tab alone, never the tool's choice", async () => {
      render(
        <NetworkToolRunLocation
          tool="ping"
          tabId="tab-1"
          tabLocation={{ kind: "agent", agentId: "a1" }}
        />
      );
      act(() => byTestId("pick-this")!.click());
      await flush();
      expect(setNetworkToolTabRunLocation).toHaveBeenCalledWith("tab-1", {
        kind: "thisComputer",
      });
      expect(setNetworkToolRunLocation).not.toHaveBeenCalled();
      expect(useRunLocationStore.getState().networkToolLocations.ping).toBeUndefined();
    });

    it("a plain tab says nothing about this tab", () => {
      render(<NetworkToolRunLocation tool="ping" tabId="tab-1" />);
      expect(byTestId("network-runloc-tab-only-ping")).toBeNull();
    });
  });

  describe("an agent that is not connected (#6878)", () => {
    it("says so and offers Connect agent", () => {
      render(
        <NetworkToolRunLocation
          tool="traceroute"
          tabId="tab-1"
          tabLocation={{ kind: "agent", agentId: "a2" }}
        />
      );
      expect(byTestId("network-runloc-offline-traceroute")?.textContent).toContain(
        "lab-pi is offline."
      );
      const connect = byTestId("network-runloc-connect-traceroute") as HTMLButtonElement;
      expect(connect.textContent).toBe("Connect agent");
      act(() => connect.click());
      expect(connectAgent).toHaveBeenCalledWith("a2");
    });

    it("also for the tool's own choice", () => {
      useRunLocationStore.setState({
        networkToolLocations: { ping: { kind: "agent", agentId: "a2" } },
      });
      render(<NetworkToolRunLocation tool="ping" />);
      expect(byTestId("network-runloc-connect-ping")).not.toBeNull();
    });

    it("says it is connecting while the agent reconnects, with no button", () => {
      render(
        <NetworkToolRunLocation
          tool="ping"
          tabId="tab-1"
          tabLocation={{ kind: "agent", agentId: "a3" }}
        />
      );
      expect(byTestId("network-runloc-offline-ping")?.textContent).toContain("Connecting to edge…");
      expect(byTestId("network-runloc-connect-ping")).toBeNull();
    });

    it("shows nothing for a connected agent or this computer", () => {
      render(
        <NetworkToolRunLocation
          tool="ping"
          tabId="tab-1"
          tabLocation={{ kind: "agent", agentId: "a1" }}
        />
      );
      expect(byTestId("network-runloc-offline-ping")).toBeNull();
      render(<NetworkToolRunLocation tool="ping" />);
      expect(byTestId("network-runloc-offline-ping")).toBeNull();
    });
  });

  describe("one tone, one glyph and the way forward (#8337)", () => {
    it("draws an offline agent as a warning: the triangle on amber, no status dot", () => {
      render(
        <NetworkToolRunLocation
          tool="ping"
          tabId="tab-1"
          tabLocation={{ kind: "agent", agentId: "a2" }}
        />
      );
      const notice = byTestId("network-runloc-offline-ping") as HTMLElement;
      expect(notice.classList.contains("ui-pane-notice--warning")).toBe(true);
      expect(notice.querySelector('[data-icon="warning"]')).not.toBeNull();
      expect(notice.querySelector(".status-dot")).toBeNull();
      expect(notice.querySelector(".ui-pane-notice__icon--warning")).not.toBeNull();
    });

    it("makes Connect agent the primary action", () => {
      render(
        <NetworkToolRunLocation
          tool="ping"
          tabId="tab-1"
          tabLocation={{ kind: "agent", agentId: "a2" }}
        />
      );
      const connect = byTestId("network-runloc-connect-ping") as HTMLElement;
      expect(connect.classList.contains("ui-btn--primary")).toBe(true);
    });

    it("says why Start is unavailable under the id Start is described by", () => {
      render(
        <NetworkToolRunLocation
          tool="ping"
          tabId="tab-1"
          tabLocation={{ kind: "agent", agentId: "a2" }}
        />
      );
      const reason = document.getElementById(runLocationReasonId("ping", null));
      expect(reason?.textContent).toMatch(/Connect the agent to run here/);
      expect(byTestId("network-runloc-offline-ping")?.contains(reason)).toBe(true);
    });

    it("draws a connecting agent in the neutral tone, never amber", () => {
      render(
        <NetworkToolRunLocation
          tool="ping"
          tabId="tab-1"
          tabLocation={{ kind: "agent", agentId: "a3" }}
        />
      );
      const notice = byTestId("network-runloc-offline-ping") as HTMLElement;
      expect(notice.classList.contains("ui-pane-notice--neutral")).toBe(true);
      expect(notice.querySelector('[data-icon="warning"]')).toBeNull();
    });
  });

  describe("the run-location line reads clearly (#7090)", () => {
    it("names the select after the tool's display name, never its id", () => {
      render(<NetworkToolRunLocation tool="port-scanner" />);
      expect(byTestId("network-runloc-port-scanner")?.getAttribute("aria-label")).toBe(
        "Run Port check on"
      );
      act(() => root.render(<NetworkToolRunLocation tool="dns-lookup" />));
      expect(byTestId("network-runloc-dns-lookup")?.getAttribute("aria-label")).toBe(
        "Run DNS lookup on"
      );
    });

    it("keeps 'This tab only' with the picker and the agent's state on a line of its own", () => {
      render(
        <NetworkToolRunLocation
          tool="ping"
          tabId="tab-1"
          tabLocation={{ kind: "agent", agentId: "a2" }}
        />
      );
      const scope = byTestId("network-runloc-tab-only-ping") as HTMLElement;
      const offline = byTestId("network-runloc-offline-ping") as HTMLElement;
      // The scope sits in the picker's row; the state is a separate block.
      expect(scope.closest(".network-panel__runon-row")).not.toBeNull();
      expect(offline.closest(".network-panel__runon-row")).toBeNull();
      expect(offline.contains(scope)).toBe(false);
      // The status itself is one whole sentence, announced as a status.
      const status = offline.querySelector('[role="status"]') as HTMLElement;
      expect(status.textContent).toBe("lab-pi is offline.");
      expect(status.textContent).not.toContain("This tab only");
    });

    it("shows the agent's state on its own for the tool's own choice too", () => {
      useRunLocationStore.setState({
        networkToolLocations: { ping: { kind: "agent", agentId: "a2" } },
      });
      render(<NetworkToolRunLocation tool="ping" />);
      expect(byTestId("network-runloc-tab-only-ping")).toBeNull();
      expect(
        byTestId("network-runloc-offline-ping")?.querySelector('[role="status"]')?.textContent
      ).toBe("lab-pi is offline.");
    });
  });
});
