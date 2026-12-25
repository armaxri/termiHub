/**
 * The counts and words of "Shut down agent" (#7123): open tabs end, tunnels and
 * services stop, background sessions keep running.
 */
import { describe, it, expect } from "vitest";
import {
  agentShutdownImpact,
  agentShutdownMessage,
  agentShutdownTitle,
  agentShutdownToast,
  type AgentShutdownImpact,
  type AgentShutdownInput,
} from "./agentShutdown";
import type { TerminalTab } from "@/types/terminal";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import type { AgentDefinitionInfo } from "@/services/api";

const AGENT = "build-box";
const ON_AGENT = { kind: "agent", agentId: AGENT };

function tab(id: string, agentId: string | null, contentType = "terminal"): TerminalTab {
  return {
    id,
    contentType,
    config: { type: "remote-session", config: agentId ? { agentId } : {} },
  } as unknown as TerminalTab;
}

function input(over: Partial<AgentShutdownInput> = {}): AgentShutdownInput {
  return {
    tabs: [],
    tabStatus: {},
    persistentSessions: {},
    definitions: [],
    agentSessions: [],
    tunnels: [],
    tunnelStates: {},
    servers: [],
    serverStates: {},
    ...over,
  };
}

const none: AgentShutdownImpact = { openTabs: 0, tunnels: 0, services: 0, backgroundSessions: 0 };

describe("agentShutdownImpact", () => {
  it("counts the live terminal tabs on the agent only", () => {
    const impact = agentShutdownImpact(
      AGENT,
      input({
        tabs: [
          tab("t1", AGENT),
          tab("t2", AGENT),
          tab("t3", "other"),
          tab("t4", AGENT, "settings"),
          tab("t5", AGENT),
        ],
        tabStatus: { t5: { status: "disconnected" } },
      })
    );
    expect(impact.openTabs).toBe(2);
  });

  it("counts each running background session once, from either source", () => {
    const entry = (state: string) => ({
      connectionId: "x",
      sessionId: null,
      state,
      attachedTabIds: [],
    });
    const impact = agentShutdownImpact(
      AGENT,
      input({
        persistentSessions: {
          [`${AGENT}:d1`]: entry("running"),
          [`${AGENT}:d2`]: entry("stopped"),
          [`other:d3`]: entry("running"),
        } as AgentShutdownInput["persistentSessions"],
        definitions: [
          { id: "d1", persistent: true },
          { id: "d4", persistent: true },
          { id: "d5", persistent: false },
        ] as AgentDefinitionInfo[],
        agentSessions: [
          {
            sessionId: "s1",
            title: "",
            type: "shell",
            status: "running",
            attached: false,
            definitionId: "d1",
          },
          {
            sessionId: "s4",
            title: "",
            type: "shell",
            status: "running",
            attached: false,
            definitionId: "d4",
          },
          {
            sessionId: "s5",
            title: "",
            type: "shell",
            status: "running",
            attached: false,
            definitionId: "d5",
          },
        ],
      })
    );
    expect(impact.backgroundSessions).toBe(2);
  });

  it("counts the running tunnels and services the agent hosts", () => {
    const impact = agentShutdownImpact(
      AGENT,
      input({
        tunnels: [
          { id: "tu1", host: ON_AGENT },
          { id: "tu2", host: ON_AGENT },
          { id: "tu3" },
        ] as unknown as TunnelConfig[],
        tunnelStates: {
          tu1: { status: "connected" },
          tu2: { status: "disconnected" },
          tu3: { status: "connected" },
        } as unknown as Record<string, TunnelState>,
        servers: [{ id: "sv1", host: ON_AGENT }] as unknown as EmbeddedServerConfig[],
        serverStates: { sv1: { status: "running" } } as unknown as Record<string, ServerState>,
      })
    );
    expect(impact.tunnels).toBe(1);
    expect(impact.services).toBe(1);
  });
});

describe("agentShutdownMessage", () => {
  it("names the agent in the title", () => {
    expect(agentShutdownTitle("Build Box")).toBe("Shut down the agent on “Build Box”?");
  });

  it("states every count with the issue's example wording", () => {
    expect(
      agentShutdownMessage({ openTabs: 2, tunnels: 1, services: 1, backgroundSessions: 3 })
    ).toBe(
      "This stops the agent on the host. " +
        "2 open tabs on it end. Its 1 tunnel and 1 service stop. " +
        "3 background sessions keep running and reattach when you connect again."
    );
  });

  it("uses singular verbs for one of a kind", () => {
    expect(agentShutdownMessage({ ...none, openTabs: 1, tunnels: 1, backgroundSessions: 1 })).toBe(
      "This stops the agent on the host. " +
        "1 open tab on it ends. Its 1 tunnel stops. " +
        "1 background session keeps running and reattaches when you connect again."
    );
    expect(agentShutdownMessage({ ...none, services: 2 })).toBe(
      "This stops the agent on the host. Its 2 services stop."
    );
  });

  it("says so when nothing runs on the agent", () => {
    expect(agentShutdownMessage(none)).toBe(
      "This stops the agent on the host. No tabs, tunnels, services or background sessions run on it."
    );
  });

  it("never claims sessions are stopped", () => {
    const text = agentShutdownMessage({ ...none, backgroundSessions: 4 });
    expect(text).not.toMatch(/stopped|cannot be undone/);
  });
});

describe("agentShutdownToast", () => {
  it("names the agent and what keeps running", () => {
    expect(agentShutdownToast("Build Box", { ...none, backgroundSessions: 3 })).toEqual({
      title: "Shut down the agent on “Build Box”",
      description: "3 background sessions keep running.",
    });
    expect(agentShutdownToast("Build Box", { ...none, backgroundSessions: 1 })?.description).toBe(
      "1 background session keeps running."
    );
  });

  it("has nothing to say when no background session keeps running", () => {
    expect(agentShutdownToast("Build Box", { ...none, openTabs: 2, tunnels: 1 })).toBeNull();
  });
});
