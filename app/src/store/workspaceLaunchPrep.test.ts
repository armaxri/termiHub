/**
 * The one workspace launch preparation (#9800): unlock once, connect agents
 * with saved credentials, resolve stored secrets. Launch and Open in new
 * window both run it.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { CredentialResolution } from "@/utils/resolveConnectionCredential";

const resolveCredential = vi.fn(
  (..._args: unknown[]): Promise<CredentialResolution> =>
    Promise.resolve({ password: null, usedStoredCredential: false, credentialType: "password" })
);
vi.mock("@/utils/resolveConnectionCredential", () => ({
  resolveConnectionCredential: (...args: unknown[]) => resolveCredential(...args),
}));

import { EMPTY_AGENTS_VIEW, setAgentsViewForTest } from "./agentsBridge";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { RemoteAgentConfig } from "@/types/terminal";
import type { SavedConnection } from "@/types/connection";
import type { WorkspaceTabGroupDef } from "@/types/workspace";
import {
  launchAgentContext,
  prepareWorkspaceLaunch,
  resolveStoredCredentials,
  type LaunchPrepStore,
} from "./workspaceLaunchPrep";

setupConnectionsRegion();

function agent(
  id: string,
  config: Partial<RemoteAgentConfig>,
  connectionState: RemoteAgentDefinition["connectionState"] = "disconnected"
): RemoteAgentDefinition {
  return {
    id,
    name: id,
    config: { host: "h", port: 22, username: "u", authMethod: "password", ...config },
    agentSettings: DEFAULT_AGENT_SETTINGS,
    isExpanded: false,
    connectionState,
  };
}

function ssh(id: string, config: Record<string, unknown>, type = "ssh"): SavedConnection {
  return { id, name: id, config: { type, config }, folderId: null } as SavedConnection;
}

/** One group whose tabs reference the given agents and connections. */
function groups(agentIds: string[], connectionIds: string[]): WorkspaceTabGroupDef[] {
  return [
    {
      name: "g",
      layout: {
        type: "split",
        direction: "horizontal",
        children: [
          {
            type: "leaf",
            tabs: agentIds.map((agentId) => ({ agentRef: { agentId, definitionId: "d" } })),
          },
          { type: "leaf", tabs: connectionIds.map((connectionRef) => ({ connectionRef })) },
        ],
      },
    } as WorkspaceTabGroupDef,
  ];
}

function store(overrides: Partial<LaunchPrepStore> = {}): LaunchPrepStore {
  return {
    credentialStoreStatus: null,
    requestUnlock: vi.fn(() => Promise.resolve(true)),
    connectRemoteAgent: vi.fn(() => Promise.resolve()),
    refreshAgentSessions: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

const LOCKED = { mode: "master_password", status: "locked" } as const;

beforeEach(() => {
  vi.clearAllMocks();
  setAgentsViewForTest({ ...EMPTY_AGENTS_VIEW });
  seedConnectionsRegion({ connections: [] });
});

describe("prepareWorkspaceLaunch (#9800)", () => {
  it("connects only referenced, disconnected agents whose secret is saved", async () => {
    setAgentsViewForTest({
      ...EMPTY_AGENTS_VIEW,
      remoteAgents: [
        agent("saved", { savePassword: true }),
        agent("ref", { authMethod: "key", credentialRef: "cred-1" }),
        agent("unsaved", {}),
        agent("agentAuth", { authMethod: "agent", savePassword: true }),
        agent("live", { savePassword: true }, "connected"),
        agent("other", { savePassword: true }),
      ],
    });
    resolveCredential.mockResolvedValueOnce({
      password: "pw",
      usedStoredCredential: true,
      credentialType: "password",
    });
    const s = store();

    const prepared = await prepareWorkspaceLaunch(
      groups(["saved", "ref", "unsaved", "agentAuth", "live"], []),
      () => s
    );

    expect(s.connectRemoteAgent).toHaveBeenCalledTimes(2);
    expect(s.connectRemoteAgent).toHaveBeenCalledWith("saved", "pw");
    // No stored secret came back: connect without one.
    expect(s.connectRemoteAgent).toHaveBeenCalledWith("ref", undefined);
    expect([...prepared!.connectedAgentIds].sort()).toEqual(["ref", "saved"]);
    expect(s.refreshAgentSessions).toHaveBeenCalledTimes(2);
  });

  it("keeps an agent whose connect failed out of the connected set", async () => {
    setAgentsViewForTest({
      ...EMPTY_AGENTS_VIEW,
      remoteAgents: [agent("a", { savePassword: true })],
    });
    const s = store({ connectRemoteAgent: vi.fn(() => Promise.reject("refused")) });

    const prepared = await prepareWorkspaceLaunch(groups(["a"], []), () => s);

    expect(prepared!.connectedAgentIds.size).toBe(0);
    expect(s.refreshAgentSessions).not.toHaveBeenCalled();
  });

  it("does not ask to unlock when no tab reads a stored secret", async () => {
    seedConnectionsRegion({
      connections: [
        ssh("unsaved", { authMethod: "password" }),
        ssh("agentAuth", { authMethod: "agent", savePassword: true }),
        ssh("unreferenced", { authMethod: "password", savePassword: true }),
      ],
    });
    const s = store({ credentialStoreStatus: LOCKED });

    const prepared = await prepareWorkspaceLaunch(groups([], ["unsaved", "agentAuth"]), () => s);

    expect(s.requestUnlock).not.toHaveBeenCalled();
    expect(prepared).not.toBeNull();
  });

  it("asks once for a connection with a shared credential, and stops when declined", async () => {
    seedConnectionsRegion({
      connections: [
        ssh("c1", { authMethod: "key", credentialRef: "cred-1" }),
        ssh("c2", { authMethod: "password", savePassword: true }),
      ],
    });
    const s = store({
      credentialStoreStatus: LOCKED,
      requestUnlock: vi.fn(() => Promise.resolve(false)),
    });

    expect(await prepareWorkspaceLaunch(groups([], ["c1", "c2"]), () => s)).toBeNull();
    expect(s.requestUnlock).toHaveBeenCalledTimes(1);
    expect(resolveCredential).not.toHaveBeenCalled();
  });

  it("does not ask while the store is unlocked", async () => {
    seedConnectionsRegion({
      connections: [ssh("c1", { authMethod: "password", savePassword: true })],
    });
    const s = store({ credentialStoreStatus: { mode: "master_password", status: "unlocked" } });

    await prepareWorkspaceLaunch(groups([], ["c1"]), () => s);

    expect(s.requestUnlock).not.toHaveBeenCalled();
  });
});

describe("resolveStoredCredentials (#9800)", () => {
  it("injects a stored secret into referenced connections only", async () => {
    const withSecret = ssh("c1", { host: "h", authMethod: "password", savePassword: true });
    const noSecret = ssh("c2", { authMethod: "password", savePassword: true });
    const noAuth = ssh("c3", { host: "h" });
    const unreferenced = ssh("c4", { authMethod: "password", savePassword: true });
    resolveCredential.mockImplementation(async (id: unknown) =>
      id === "c1"
        ? { password: "pw", usedStoredCredential: true, credentialType: "password" }
        : { password: null, usedStoredCredential: false, credentialType: "password" }
    );

    const out = await resolveStoredCredentials(
      [withSecret, noSecret, noAuth, unreferenced],
      new Set(["c1", "c2", "c3"])
    );

    expect(out[0].config.config).toEqual({
      host: "h",
      authMethod: "password",
      savePassword: true,
      password: "pw",
    });
    expect(out.slice(1)).toEqual([noSecret, noAuth, unreferenced]);
    expect(resolveCredential).toHaveBeenCalledTimes(2);
  });
});

// FTP, RDP and VNC have no auth method: they sign in with their password, so
// "Save credentials" reads it on a workspace launch like a sidebar connect (#10060).
describe("passwords of types without an auth method (#10060)", () => {
  const stored = (id: unknown) =>
    Promise.resolve<CredentialResolution>({
      password: `pw-${String(id)}`,
      usedStoredCredential: true,
      credentialType: "password",
    });

  it("injects the saved password of FTP, RDP and VNC connections", async () => {
    resolveCredential.mockImplementation(stored);
    const conns = ["ftp", "rdp", "vnc"].map((type) =>
      ssh(type, { host: "h", savePassword: true }, type)
    );

    const out = await resolveStoredCredentials(conns, new Set(["ftp", "rdp", "vnc"]));

    expect(out.map((c) => c.config.config.password)).toEqual(["pw-ftp", "pw-rdp", "pw-vnc"]);
    for (const type of ["ftp", "rdp", "vnc"]) {
      expect(resolveCredential).toHaveBeenCalledWith(type, "password", true, undefined, undefined);
    }
  });

  it("reads nothing with Save credentials off or for an anonymous FTP login", async () => {
    resolveCredential.mockImplementation(stored);
    const conns = [
      ssh("ftp", { host: "h" }, "ftp"),
      ssh("rdp", { host: "h", savePassword: false }, "rdp"),
      ssh("vnc", { host: "h" }, "vnc"),
      ssh("anon", { host: "h", anonymous: true, savePassword: true }, "ftp"),
    ];

    const out = await resolveStoredCredentials(conns, new Set(["ftp", "rdp", "vnc", "anon"]));

    expect(out).toEqual(conns);
    expect(resolveCredential).not.toHaveBeenCalled();
  });

  it("unlocks a locked store once for a saved FTP/RDP/VNC password", async () => {
    resolveCredential.mockImplementation(stored);
    seedConnectionsRegion({
      connections: [
        ssh("ftp", { host: "h", savePassword: true }, "ftp"),
        ssh("vnc", { host: "h", savePassword: true }, "vnc"),
      ],
    });
    const s = store({ credentialStoreStatus: LOCKED });

    const prepared = await prepareWorkspaceLaunch(groups([], ["ftp", "vnc"]), () => s);

    expect(s.requestUnlock).toHaveBeenCalledTimes(1);
    expect(prepared!.connections.map((c) => c.config.config.password)).toEqual([
      "pw-ftp",
      "pw-vnc",
    ]);
  });

  it("does not ask to unlock for an anonymous FTP login", async () => {
    seedConnectionsRegion({
      connections: [ssh("anon", { host: "h", anonymous: true, savePassword: true }, "ftp")],
    });
    const s = store({ credentialStoreStatus: LOCKED });

    await prepareWorkspaceLaunch(groups([], ["anon"]), () => s);

    expect(s.requestUnlock).not.toHaveBeenCalled();
    expect(resolveCredential).not.toHaveBeenCalled();
  });
});

describe("launchAgentContext (#9800)", () => {
  it("counts an agent the launch connected as connected", () => {
    setAgentsViewForTest({
      ...EMPTY_AGENTS_VIEW,
      remoteAgents: [agent("a", {}), agent("b", {}), agent("c", {}, "connected")],
    });

    const ctx = launchAgentContext(new Set(["a"]));

    expect(ctx.agents.map((a) => [a.id, a.connected])).toEqual([
      ["a", true],
      ["b", false],
      ["c", true],
    ]);
  });
});
