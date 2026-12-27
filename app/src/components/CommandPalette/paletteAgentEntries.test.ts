import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  DEFAULT_AGENT_SETTINGS,
  type RemoteAgentDefinition,
  type SavedConnection,
} from "@/types/connection";
import type { AgentFavoriteCandidate } from "@/utils/connectionFavorites";
import { useAppStore } from "@/store/appStore";
import { clearOverrides, getActionAccelerator, setOverride } from "@/services/keybindings";
import { searchSections, emptyQuerySections } from "./paletteRanking";
import type { PaletteEntry } from "./paletteEntry";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useDiagnosticsDialogStore } from "@/components/Diagnostics/diagnosticsDialogStore";

const requestAgentRowAction = vi.fn();
vi.mock("@/components/Sidebar/AgentNode/agentRowRequest", () => ({
  requestAgentRowAction: (...args: unknown[]) => requestAgentRowAction(...args),
}));
const openAgentShellSession = vi.fn();
vi.mock("@/components/Sidebar/AgentNode/openAgentShellSession", () => ({
  openAgentShellSession: (...args: unknown[]) => openAgentShellSession(...args),
}));

import {
  AGENT_CONNECTED_ITEMS,
  type AgentMenuItemSpec,
} from "@/components/Sidebar/AgentNode/agentRowAction";
import {
  agentConnectionEntries,
  agentFromSshEntries,
  agentPaletteState,
  remoteAgentEntries,
  runAgentRowEntry,
  type AgentPaletteSources,
} from "./paletteAgentEntries";

const NOT_INSTALLED = "[thub-code:agent_missing] termihub-agent: not found";

function agent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: "pi",
    name: "Raspberry",
    description: "Lab bench",
    config: { host: "pi.lan", port: 22, username: "me", authMethod: "key" },
    connectionState: "disconnected",
    isExpanded: false,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    ...overrides,
  } as RemoteAgentDefinition;
}

function sources(
  remoteAgents: RemoteAgentDefinition[],
  extra: Partial<AgentPaletteSources> = {}
): AgentPaletteSources {
  return {
    remoteAgents,
    agentCandidates: [],
    setupPhases: {},
    desktopVersion: "1.2.0",
    ...extra,
  };
}

const agentEntry = (entries: PaletteEntry[]) =>
  entries.find((e) => e.kind === "agent") as Extract<PaletteEntry, { kind: "agent" }>;
const keys = (entries: PaletteEntry[]) => entries.map((e) => e.key);

beforeEach(() => {
  requestAgentRowAction.mockClear();
  openAgentShellSession.mockClear();
});

describe("agentPaletteState (#8516)", () => {
  it("offers the row's action in each state, in the row's words", () => {
    expect(agentPaletteState(agent(), undefined, "1.2.0")).toMatchObject({
      state: "Offline",
      action: "connect",
    });
    expect(agentPaletteState(agent({ lastError: "boom" }), undefined, "1.2.0")).toMatchObject({
      state: "Connection failed",
      action: "reconnect",
    });
    expect(
      agentPaletteState(agent({ lastError: NOT_INSTALLED }), undefined, "1.2.0")
    ).toMatchObject({ action: "setup" });
    expect(
      agentPaletteState(agent({ connectionState: "connecting" }), undefined, "1.2.0")
    ).toMatchObject({ action: "cancel-connect" });
    expect(
      agentPaletteState(agent({ connectionState: "reconnecting" }), undefined, "1.2.0")
    ).toMatchObject({ action: "stop-reconnecting" });
    expect(
      agentPaletteState(agent({ connectionState: "connected" }), undefined, "1.2.0")
    ).toMatchObject({ state: "Connected", action: "new-connection", updateRequired: false });
  });

  it("offers Update agent… on a connected agent that must be updated", () => {
    const old = agent({
      connectionState: "connected",
      capabilities: { agentVersion: "0.1.0" } as never,
    });
    expect(agentPaletteState(old, undefined, "1.2.0")).toMatchObject({
      state: "Update required",
      action: "update",
      updateRequired: true,
    });
  });

  it("offers nothing while a setup installs the agent", () => {
    expect(agentPaletteState(agent(), "installing", "1.2.0").action).toBeNull();
  });
});

describe("remoteAgentEntries (#8516)", () => {
  it("lists an offline agent with Edit, then New remote agent", () => {
    expect(keys(remoteAgentEntries(sources([agent()])))).toEqual([
      "agent:pi",
      "command:edit-agent-pi",
      "command:new-remote-agent",
    ]);
  });

  it("adds New shell session, Crash reports… and Disconnect while the agent is connected", () => {
    const entries = remoteAgentEntries(sources([agent({ connectionState: "connected" })]));
    // Each leads with the agent's name and says its action at the end (#8737).
    expect(entries.map((e) => [e.label, e.kind === "command" ? (e.does ?? null) : null])).toEqual([
      ["Raspberry", null],
      ["Raspberry", "New shell session"],
      ["Raspberry", "Crash reports…"],
      ["Raspberry", "Disconnect"],
      ["Raspberry", "Edit"],
      ["New remote agent…", null],
    ]);
  });

  it("keeps each action's verb phrase for a search (#8737)", () => {
    const entries = remoteAgentEntries(sources([agent({ connectionState: "connected" })]));
    const phrases = entries.flatMap((e) => (e.kind === "command" && e.searchText) || []);
    expect(phrases).toEqual([
      "New shell session: Raspberry",
      "Crash reports…: Raspberry",
      "Disconnect: Raspberry",
      "Edit remote agent: Raspberry",
    ]);
    const hits = searchSections(entries, "disconnect rasp").flatMap((s) => s.entries);
    expect(hits[0].key).toBe("command:disconnect-agent-pi");
  });

  it("follows the agent menu's order, words, glyphs and second lines (#8562)", () => {
    const entries = remoteAgentEntries(sources([agent({ connectionState: "connected" })]));
    const commands = entries.filter(
      (e): e is Extract<PaletteEntry, { kind: "command" }> =>
        e.kind === "command" && e.key.endsWith("-agent-pi") && !e.key.startsWith("command:edit")
    );
    // The menu lists New shell session, then Crash reports…, before Disconnect (#8522, #9170).
    const menu = [
      AGENT_CONNECTED_ITEMS.newShell,
      AGENT_CONNECTED_ITEMS.crashReports,
      AGENT_CONNECTED_ITEMS.disconnect,
    ];
    expect(commands.map((c) => c.key)).toEqual([
      "command:new-shell-agent-pi",
      "command:crash-reports-agent-pi",
      "command:disconnect-agent-pi",
    ]);
    commands.forEach((command, i) => {
      const spec: AgentMenuItemSpec = menu[i];
      expect(command.label).toBe("Raspberry");
      expect(command.does).toBe(spec.label);
      expect(command.icon).toBe(spec.Icon);
      expect(command.description).toBe(spec.description);
    });
    // New shell session draws the shell glyph, not the terminal panel one.
    expect(commands[0].icon).not.toBe(MEANING_ICONS.terminal);
    expect(commands[2].description).toBeTruthy();
  });

  it("opens the agent's crash reports from Crash reports… (#9170)", () => {
    useDiagnosticsDialogStore.setState({ viewedAgentReportsOf: null });
    const entries = remoteAgentEntries(sources([agent({ connectionState: "connected" })]));
    const crash = entries.find((e) => e.key === "command:crash-reports-agent-pi");
    expect(crash?.kind).toBe("command");
    if (crash?.kind === "command") crash.run();
    expect(useDiagnosticsDialogStore.getState().viewedAgentReportsOf).toBe("pi");
  });

  it("offers Crash reports… only while the agent is connected (#9170)", () => {
    expect(keys(remoteAgentEntries(sources([agent()])))).not.toContain(
      "command:crash-reports-agent-pi"
    );
  });

  it("keeps New shell session away while the agent must be updated", () => {
    const old = agent({
      connectionState: "connected",
      capabilities: { agentVersion: "0.1.0" } as never,
    });
    expect(keys(remoteAgentEntries(sources([old])))).not.toContain("command:new-shell-agent-pi");
  });

  it("shows an agent with no action as unavailable, saying its state", async () => {
    const { isDisabled, disabledReason } = await import("./paletteEntry");
    const entry = agentEntry(
      remoteAgentEntries(sources([agent()], { setupPhases: { pi: "installing" } }))
    );
    expect(isDisabled(entry)).toBe(true);
    expect(disabledReason(entry)).toBe("Installing…");
  });

  it("is found by the agent's name, host, description and kind words", () => {
    const entries = remoteAgentEntries(sources([agent()]));
    for (const query of ["Raspb", "pi.lan", "bench", "remote agent"]) {
      const hits = searchSections(entries, query).flatMap((s) => s.entries);
      expect(keys(hits)).toContain("agent:pi");
    }
  });

  it("lists agents and their actions under Remote agents on the empty list", () => {
    const sections = emptyQuerySections(remoteAgentEntries(sources([agent()])), []);
    // With nothing saved, "New remote agent" leads Get started (#8535).
    expect(sections.map((s) => s.label)).toEqual(["Get started", "Remote agents"]);
    expect(sections[1].entries.map((e) => e.key)).toContain("agent:pi");
  });

  it("shows one row per agent on the empty list, its own (#8737)", () => {
    const entries = remoteAgentEntries(sources([agent({ connectionState: "connected" })]));
    const sections = emptyQuerySections(entries, []);
    const agents = sections.find((s) => s.id === "agents");
    expect(agents?.entries.map((e) => e.key)).toEqual(["agent:pi"]);
  });

  it("falls back to an agent's first action that can run while its own row cannot", () => {
    const entries = remoteAgentEntries(sources([agent()], { setupPhases: { pi: "installing" } }));
    const sections = emptyQuerySections(entries, []);
    const agents = sections.find((s) => s.id === "agents");
    expect(agents?.entries.map((e) => e.key)).toEqual(["command:edit-agent-pi"]);
  });

  it("runs the row's own action on the agent's row; New connection opens the editor", () => {
    runAgentRowEntry(agentEntry(remoteAgentEntries(sources([agent()]))));
    expect(requestAgentRowAction).toHaveBeenCalledWith("pi", "connect");

    const openAgentDefinitionEditorTab = vi.fn();
    useAppStore.setState({ openAgentDefinitionEditorTab } as never);
    runAgentRowEntry(
      agentEntry(remoteAgentEntries(sources([agent({ connectionState: "connected" })])))
    );
    expect(openAgentDefinitionEditorTab).toHaveBeenCalledWith("pi", "new", null);
  });

  it("disconnects on the agent's row and opens a shell session on the agent", () => {
    const connected = agent({ connectionState: "connected" });
    const entries = remoteAgentEntries(sources([connected]));
    const run = (key: string) =>
      (entries.find((e) => e.key === key) as Extract<PaletteEntry, { kind: "command" }>).run();
    run("command:disconnect-agent-pi");
    expect(requestAgentRowAction).toHaveBeenCalledWith("pi", "disconnect");
    run("command:new-shell-agent-pi");
    expect(openAgentShellSession).toHaveBeenCalledWith(connected);
  });

  it("opens the agent's editor and the new agent editor", () => {
    const openConnectionEditorTab = vi.fn();
    useAppStore.setState({ openConnectionEditorTab } as never);
    const entries = remoteAgentEntries(sources([agent()]));
    for (const e of entries.filter((x) => x.kind === "command")) {
      (e as Extract<PaletteEntry, { kind: "command" }>).run();
    }
    expect(openConnectionEditorTab.mock.calls).toEqual([["pi"], ["new-remote-agent"]]);
  });
});

describe("agentConnectionEntries (#8516)", () => {
  const candidate: AgentFavoriteCandidate = {
    key: "agent:pi:d1",
    agent: agent(),
    definitionId: "d1",
    details: { name: "Build shell", sessionType: "shell" } as never,
    starred: false,
  };

  it("lists a connection saved on an agent under its own name", () => {
    expect(agentConnectionEntries([candidate])).toEqual([
      expect.objectContaining({
        kind: "agent-connection",
        key: "agent-connection:pi:d1",
        label: "Build shell",
        agentName: "Raspberry",
        definitionId: "d1",
      }),
    ]);
  });

  it("is found by its name and by its agent's name", () => {
    const entries = agentConnectionEntries([candidate]);
    for (const query of ["Build", "Raspberry"]) {
      expect(keys(searchSections(entries, query).flatMap((s) => s.entries))).toEqual([
        "agent-connection:pi:d1",
      ]);
    }
  });
});

describe("Use SSH connection as remote agent… (#9470)", () => {
  const ssh: SavedConnection = {
    id: "build",
    name: "Build Box",
    folderId: null,
    config: { type: "ssh", config: { host: "build.example.com", username: "builder" } },
  };
  const telnet: SavedConnection = {
    id: "sw1",
    name: "Switch",
    folderId: null,
    config: { type: "telnet", config: { host: "sw1" } },
  };

  it("follows New remote agent when there is an SSH connection, as a picker", () => {
    const entries = remoteAgentEntries(sources([], { connections: [ssh, telnet] }));
    expect(keys(entries)).toEqual(["command:new-remote-agent", "command:agent-from-ssh"]);
    const pick = entries[1] as Extract<PaletteEntry, { kind: "command" }>;
    expect(pick.picker).toBe("agent-from-ssh");
    expect(pick.agent).toBe(true);
  });

  it("shows the key a user bound to it (#9548)", () => {
    const row = () =>
      remoteAgentEntries(sources([], { connections: [ssh] })).find(
        (e) => e.key === "command:agent-from-ssh"
      ) as Extract<PaletteEntry, { kind: "command" }>;
    expect(row().accelerator).toBeNull();
    setOverride("agent-from-ssh", { key: "k", ctrl: true, alt: true, shift: true });
    try {
      expect(row().accelerator).toBe(getActionAccelerator("agent-from-ssh"));
      expect(row().accelerator).toMatch(/K$/);
    } finally {
      clearOverrides();
    }
  });

  it("is not listed without an SSH connection", () => {
    expect(keys(remoteAgentEntries(sources([], { connections: [telnet] })))).toEqual([
      "command:new-remote-agent",
    ]);
  });

  it("picks among the SSH connections and opens New remote agent copied from one", () => {
    const openConnectionEditorTab = vi.fn();
    useAppStore.setState({ openConnectionEditorTab });
    const picks = agentFromSshEntries([ssh, telnet]);
    expect(picks.map((e) => e.label)).toEqual(["Build Box"]);
    (picks[0] as Extract<PaletteEntry, { kind: "command" }>).run();
    expect(openConnectionEditorTab).toHaveBeenCalledWith("new-remote-agent", null, undefined, {
      type: "remote",
      config: { host: "build.example.com", username: "builder" },
      from: { label: "From SSH connection “Build Box”", route: null },
    });
  });
});
