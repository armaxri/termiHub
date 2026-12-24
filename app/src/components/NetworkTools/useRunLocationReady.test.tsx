/**
 * The one "can it run here" check every network tool panel shares (#8337).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

import type { RemoteAgentDefinition } from "@/types/connection";
import type { NetworkTool } from "@/types/terminal";
import type { RunLocation } from "@/utils/runLocation";
import { useRunLocationStore } from "@/store/runLocationStore";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { NetworkToolRunLocationContext, NetworkToolTabContext } from "./networkToolTab";
import {
  runLocationReasonId,
  useRunLocationReady,
  type RunLocationReadiness,
} from "./useRunLocationReady";

function agent(
  id: string,
  name: string,
  connectionState: RemoteAgentDefinition["connectionState"]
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

let container: HTMLDivElement;
let root: Root;
let seen: RunLocationReadiness | null = null;

function Probe({ tool, tabLocation }: { tool: NetworkTool; tabLocation?: RunLocation }) {
  seen = useRunLocationReady(tool, tabLocation);
  return null;
}

function readiness(
  tool: NetworkTool,
  opts: { tabId?: string; context?: RunLocation; tabLocation?: RunLocation } = {}
): RunLocationReadiness {
  act(() =>
    root.render(
      <NetworkToolTabContext.Provider value={opts.tabId ?? null}>
        <NetworkToolRunLocationContext.Provider value={opts.context}>
          <Probe tool={tool} tabLocation={opts.tabLocation} />
        </NetworkToolRunLocationContext.Provider>
      </NetworkToolTabContext.Provider>
    )
  );
  return seen!;
}

setupAgentsRegion();

describe("useRunLocationReady (#8337)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    seen = null;
    seedAgentsRegion({
      remoteAgents: [
        agent("up", "build-server", "connected"),
        agent("down", "lab-pi", "disconnected"),
        agent("busy", "edge", "reconnecting"),
      ],
    });
    useRunLocationStore.setState({ networkToolLocations: {} });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is ready on this computer", () => {
    const r = readiness("ping");
    expect(r.ready).toBe(true);
    expect(r.block).toBeNull();
    expect(r.startProps).toEqual({});
  });

  it("is ready on a connected agent", () => {
    useRunLocationStore.setState({
      networkToolLocations: { ping: { kind: "agent", agentId: "up" } },
    });
    expect(readiness("ping").ready).toBe(true);
  });

  it("is ready when the chosen agent is no longer listed (the selector says so)", () => {
    useRunLocationStore.setState({
      networkToolLocations: { ping: { kind: "agent", agentId: "gone" } },
    });
    expect(readiness("ping").ready).toBe(true);
  });

  it("blocks an offline agent, says why and describes Start by the reason", () => {
    useRunLocationStore.setState({
      networkToolLocations: { traceroute: { kind: "agent", agentId: "down" } },
    });
    const r = readiness("traceroute", { tabId: "tab-7" });
    expect(r.ready).toBe(false);
    expect(r.block).toMatchObject({
      agentId: "down",
      name: "lab-pi",
      state: "disconnected",
      heading: "lab-pi is offline.",
      reasonId: runLocationReasonId("traceroute", "tab-7"),
    });
    expect(r.block?.reason).toMatch(/Connect the agent/);
    expect(r.startProps).toEqual({
      "aria-disabled": true,
      "aria-describedby": "network-runloc-why-tab-7-traceroute",
      "data-blocked": "run-location",
    });
  });

  it("blocks an agent that is still connecting, with its own words", () => {
    useRunLocationStore.setState({
      networkToolLocations: { ping: { kind: "agent", agentId: "busy" } },
    });
    const r = readiness("ping");
    expect(r.ready).toBe(false);
    expect(r.block?.state).toBe("connecting");
    expect(r.block?.heading).toBe("Connecting to edge…");
  });

  it("follows the tab's own place over the tool's choice (#6878)", () => {
    useRunLocationStore.setState({
      networkToolLocations: { ping: { kind: "agent", agentId: "up" } },
    });
    expect(readiness("ping", { context: { kind: "agent", agentId: "down" } }).ready).toBe(false);
    expect(
      readiness("ping", {
        context: { kind: "agent", agentId: "down" },
        tabLocation: { kind: "agent", agentId: "up" },
      }).ready
    ).toBe(true);
  });

  it("gives each tab of a tool its own reason id", () => {
    expect(runLocationReasonId("ping", "a")).not.toBe(runLocationReasonId("ping", "b"));
    expect(runLocationReasonId("ping", null)).not.toBe(runLocationReasonId("wol", null));
  });
});
