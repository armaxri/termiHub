/**
 * Runtime wire-contract tests for the IPC layer (#3837).
 *
 * The ts-rs bindings in `app/src/types/generated/` make `tsc` catch a *renamed*
 * Rust field, but not a serde-only change to what the backend actually puts on
 * the wire — a `skip_serializing_if` turning `null` into an absent key, a serde
 * `rename` of an enum variant, a flattened catch-all map that starts or stops
 * spilling keys. So instead of hand-typed `invoke` responses, every test here
 * feeds the real `app/src/services` wrapper the **golden JSON the Rust types
 * serialize**: `app/src/test/fixtures/wire/*.json`, written by the
 * `ipc_wire_fixtures` test in `app/src-tauri/src/ipc_wire_fixtures.rs` and kept
 * current by the `code-quality` CI job. The assertions pin the wrapper's output
 * (and, where a helper consumes it, what that helper derives), so a serde change
 * that regenerates a fixture fails here.
 *
 * Keys are pinned as exact sorted key sets where presence matters: that is what
 * turns "absent" vs "`null`" vs "renamed" into a test failure.
 *
 * No runtime decoder (zod etc.) is used: every IPC DTO is already a ts-rs type,
 * so a second, hand-maintained runtime schema would duplicate the contract,
 * and decoding on every IPC call would put a cost on hot paths such as the
 * projection frames. These fixtures verify the same thing in CI at zero runtime
 * cost.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { invoke } from "@tauri-apps/api/core";

import agentFixture from "@/test/fixtures/wire/agent.json";
import appUpdateFixture from "@/test/fixtures/wire/app_update.json";
import connectionsFixture from "@/test/fixtures/wire/connections.json";
import openPortsFixture from "@/test/fixtures/wire/open_ports.json";
import projectionFixture from "@/test/fixtures/wire/projection.json";
import sessionFixture from "@/test/fixtures/wire/session.json";
import settingsFixture from "@/test/fixtures/wire/settings.json";
import workspaceFixture from "@/test/fixtures/wire/workspace.json";

/** The channels `TauriTransport.subscribe` opens, so a test can push frames. */
const channels: Array<{ onmessage: (frame: unknown) => void }> = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {
    onmessage: (frame: unknown) => void = () => {};
    constructor() {
      channels.push(this);
    }
  },
}));

import {
  connectAgent,
  createTerminal,
  downloadAppUpdate,
  installAppUpdateAndRestart,
  getSettings,
  getSshAlgorithms,
  getDirectoryFallback,
  listAgentConnections,
  loadConnectionsAndFolders,
} from "./api";
import { networkOpenPorts } from "./networkApi";
import { loadWorkspace } from "./workspaceApi";
import { ProjectionClient } from "./transport/ProjectionClient";
import { TauriTransport } from "./transport/TauriTransport";
import {
  buildTabGroupsFromWorkspace,
  countWorkspaceTabs,
  getWorkspaceLeaves,
} from "@/utils/workspaceLayout";
import type { PanelNode } from "@/types/terminal";
import { parseBackendError } from "@/utils/backendErrorCode";
import { connectionErrorKindFromCode } from "@/utils/connectionErrorHints";
import { sshSecurityChip } from "@/utils/sshSecurityChip";
import {
  describeAppUpdateError,
  toAppUpdateError,
} from "@/components/UpdateNotification/appUpdateError";

const mockedInvoke = vi.mocked(invoke);

/** Respond to the next `invoke` with a golden wire fixture. */
function respondWith(fixture: unknown): void {
  mockedInvoke.mockResolvedValueOnce(fixture);
}

function keys(value: object): string[] {
  return Object.keys(value).sort();
}

beforeEach(() => {
  mockedInvoke.mockReset();
  channels.length = 0;
});

describe("wire contract: connections / folders load", () => {
  it("decodes the serialized ConnectionData", async () => {
    respondWith(connectionsFixture.loadConnectionsAndFolders);
    const data = await loadConnectionsAndFolders();

    expect(mockedInvoke).toHaveBeenCalledWith("load_connections_and_folders");
    expect(keys(data)).toEqual(["agents", "connections", "externalErrors", "folders"]);

    const [full, bare] = data.connections;
    expect(keys(full)).toEqual([
      "config",
      "folderId",
      "icon",
      "id",
      "name",
      "sourceFile",
      "terminalOptions",
    ]);
    expect(full.config.type).toBe("ssh");
    // The legacy key is rewritten on the way through the backend.
    expect(full.config.config).toMatchObject({ autoReconnect: true, port: 2222 });
    expect(full.config.config).not.toHaveProperty("resilientReconnect");
    expect(full.terminalOptions).toMatchObject({
      cursorStyle: "bar",
      lineEnding: "crlf",
      lineHeight: 1.25,
      fontSize: 14,
    });
    // An unmodelled terminal option rides the flatten catch-all verbatim.
    expect(full.terminalOptions).toHaveProperty("futureTerminalOption", { nested: [1, 2] });
    expect(full.sourceFile).toBe("/home/me/shared/team.json");

    // Unset optionals are ABSENT; `folderId` is present-as-null.
    expect(keys(bare)).toEqual(["config", "folderId", "id", "name"]);
    expect(bare.folderId).toBeNull();
    expect(bare.config).toEqual({ type: "local", config: {} });

    const [root, nested] = data.folders;
    expect(keys(root)).toEqual(["id", "isExpanded", "name", "parentId"]);
    expect(root.parentId).toBeNull();
    expect(root.isExpanded).toBe(true);
    expect(nested.parentId).toBe("Work");

    const [agent] = data.agents;
    expect(keys(agent)).toEqual(["agentSettings", "config", "id", "name"]);
    expect(agent.config).toMatchObject({ host: "pi.local", port: 22, authMethod: "password" });
    expect(agent.config).not.toHaveProperty("password");
    expect(agent.agentSettings).toMatchObject({
      enableMonitoring: true,
      logLevel: "info",
      verboseTracing: false,
    });

    expect(data.externalErrors).toEqual([
      { filePath: "/home/me/broken.json", error: "expected value at line 1 column 1" },
    ]);
  });
});

describe("wire contract: SSH algorithms (#5896)", () => {
  it("feeds the popover's cipher, MAC and key-exchange rows", async () => {
    const config = { type: "ssh" as const, config: { host: "h", username: "u" } };
    const fixtures = sessionFixture.sshAlgorithms;

    respondWith(fixtures.withMac);
    const withMac = await getSshAlgorithms("s-1");
    expect(mockedInvoke).toHaveBeenLastCalledWith("get_ssh_algorithms", { sessionId: "s-1" });
    const rows = sshSecurityChip(config, [], false, withMac)!.rows;
    expect(rows.find((r) => r.id === "encryption")!.value).toBe("aes256-ctr");
    expect(rows.find((r) => r.id === "integrity")!.value).toBe("hmac-sha2-256-etm");
    expect(rows.find((r) => r.id === "keyExchange")!.value).toBe("curve25519-sha256");
    expect(rows.find((r) => r.id === "hostKeyAlgorithm")!.value).toBe("rsa-sha2-512");

    respondWith(fixtures.aead);
    const aead = await getSshAlgorithms("s-1");
    expect(aead!.mac).toBeNull();
    const aeadRows = sshSecurityChip(config, [], false, aead)!.rows;
    expect(aeadRows.find((r) => r.id === "encryption")!.value).toBe("chacha20-poly1305");
    expect(aeadRows.find((r) => r.id === "integrity")).toBeUndefined();

    respondWith(fixtures.none);
    const none = await getSshAlgorithms("s-1");
    expect(none).toBeNull();
    const fallback = sshSecurityChip(config, [], false, none)!.rows;
    expect(fallback.find((r) => r.id === "encryption")!.value).toBe("Encrypted (SSH)");
  });
});

describe("wire contract: directory fallback (#6757)", () => {
  it("names the missing directory, with or without where the shell started", async () => {
    const fixtures = sessionFixture.directoryFallback;

    respondWith(fixtures.home);
    expect(await getDirectoryFallback("s-1")).toEqual({
      missing: "/srv/gone",
      startedIn: "/home/u",
    });
    expect(mockedInvoke).toHaveBeenLastCalledWith("get_directory_fallback", { sessionId: "s-1" });

    respondWith(fixtures.unknownHome);
    const unknown = await getDirectoryFallback("s-1");
    expect(unknown?.missing).toBe("/srv/gone");
    expect(unknown?.startedIn).toBeUndefined();

    respondWith(fixtures.none);
    expect(await getDirectoryFallback("s-1")).toBeNull();
  });
});

describe("wire contract: session create", () => {
  it("returns the backend's session id string for local and agent tabs", async () => {
    respondWith(sessionFixture.createConnection);
    const local = await createTerminal({ type: "local", config: {} });
    expect(local).toBe("3f2b8c1e-5a4d-4e7b-9c0a-1d2e3f4a5b6c");
    expect(mockedInvoke).toHaveBeenLastCalledWith(
      "create_connection",
      expect.objectContaining({ typeId: "local", agentId: null })
    );

    respondWith(sessionFixture.createConnection);
    const remote = await createTerminal({
      type: "remote-session",
      config: { agentId: "agent-pi", sessionType: "serial", port: "/dev/ttyUSB0" },
    });
    expect(remote).toBe(local);
    expect(mockedInvoke).toHaveBeenLastCalledWith(
      "create_connection",
      expect.objectContaining({ typeId: "serial", agentId: "agent-pi" })
    );
  });

  // #5183: a refused / unreachable / unresolvable host rejects with a typed
  // code and a message free of the stacked `Failed to spawn terminal: Spawn
  // failed:` prefixes, which the overlay's hint selection keys off.
  it("rejects a failed connect with a typed code and an unprefixed message", async () => {
    const failures = sessionFixture.connectFailures;
    const expected = { refused: "refused", unreachable: "unreachable", dns: "dns" } as const;
    for (const [name, kind] of Object.entries(expected)) {
      const envelope = failures[name as keyof typeof expected];
      expect(keys(envelope)).toEqual(["code", "details", "message"]);
      mockedInvoke.mockRejectedValueOnce(envelope);
      const err = await createTerminal({ type: "ssh", config: {} }).catch((e: unknown) => e);
      const parsed = parseBackendError(err);
      expect(connectionErrorKindFromCode(parsed.code)).toBe(kind);
      expect(parsed.message).not.toMatch(/failed:/i);
      expect(parsed.message).not.toContain("[thub-code:");
    }
    expect(failures.refused.message).toBe("db.internal:2222: Connection refused (os error 61)");
    // An untyped spawn failure is the backend's own words too (#6588), and
    // has no hint kind.
    expect(failures.untyped).toEqual({
      code: "spawn_failed",
      message: "pty closed",
      details: null,
    });
    // Docker attach and runtime failures carry their own kinds (#6588).
    expect(connectionErrorKindFromCode(failures.containerStopped.code)).toBe("not-running");
    expect(failures.containerStopped.message).toBe("Container “web” is not running");
    expect(connectionErrorKindFromCode(failures.runtimeUnavailable.code)).toBe(
      "runtime-unavailable"
    );
    expect(failures.runtimeUnavailable.message).not.toMatch(/failed:/i);
    // SSH key, algorithm, proxy and shell failures carry their kinds (#6589).
    expect(connectionErrorKindFromCode(failures.keyUnusable.code)).toBe("key-unusable");
    // A missing key file is its own kind (#7900).
    expect(connectionErrorKindFromCode(failures.keyMissing.code)).toBe("key-missing");
    expect(connectionErrorKindFromCode(failures.noCommonAlgorithm.code)).toBe(
      "no-common-algorithm"
    );
    expect(connectionErrorKindFromCode(failures.proxyFailed.code)).toBe("proxy-failed");
    expect(connectionErrorKindFromCode(failures.shellRefused.code)).toBe("shell-refused");
    expect(failures.keyUnusable.message).not.toMatch(/Spawn failed/);
    expect(connectionErrorKindFromCode(failures.untyped.code)).toBe("other");
  });

  it("names the saved connection a session is opened for, and only then (#3876)", async () => {
    respondWith(sessionFixture.createConnection);
    await createTerminal({ type: "ssh", config: {} }, undefined, false, false, false, "Work/files");
    expect(mockedInvoke).toHaveBeenLastCalledWith(
      "create_connection",
      expect.objectContaining({ typeId: "ssh", savedConnectionId: "Work/files" })
    );

    respondWith(sessionFixture.createConnection);
    await createTerminal({ type: "local", config: {} });
    const args = mockedInvoke.mock.lastCall?.[1] as Record<string, unknown>;
    expect(args).not.toHaveProperty("savedConnectionId");
  });
});

describe("wire contract: agent connect / definitions", () => {
  const agentConfig = { host: "pi.local", port: 22, username: "pi", authMethod: "key" as const };

  it("decodes a current agent's connect result", async () => {
    respondWith(agentFixture.connectAgent);
    const result = await connectAgent("agent-pi", agentConfig);

    expect(keys(result)).toEqual(["agentVersion", "capabilities", "protocolVersion"]);
    expect(result.protocolVersion).toBe("0.9.0");
    expect(result.capabilities.maxSessions).toBe(16);
    expect(result.capabilities.availableShells).toEqual(["/bin/bash", "/bin/zsh"]);
    expect(result.capabilities.dockerAvailable).toBe(true);
    expect(result.capabilities.toolStreaming).toBe(true);
    expect(result.capabilities.hostFileAttributeOps).toEqual({
      permissions: false,
      owner: false,
      symlink: false,
    });
    expect(result.capabilities.fileCreateNew).toBe(true);
    expect(result.capabilities.definitionIconStyle).toBe(true);
    expect(result.capabilities.connectionDescription).toBe(true);
    expect(result.capabilities.serialPortRescan).toBe(true);
    expect(result.capabilities.fileTruncate).toBe(true);
    expect(result.capabilities.fileReplace).toBe(true);
    expect(result.capabilities.requestCancel).toBe(true);
    expect(result.capabilities.hostAddresses).toBe(true);
    expect(result.capabilities.connectionTypes[0]).toMatchObject({
      typeId: "local",
      displayName: "Local shell",
    });
  });

  it("re-serializes an older agent's omitted capabilities explicitly", async () => {
    respondWith(agentFixture.connectAgentLegacy);
    const result = await connectAgent("agent-old", agentConfig);

    // `#[serde(default)]` fields come back present (empty / false / ""), never
    // absent, even though the generated type marks them optional.
    expect(keys(result.capabilities)).toEqual([
      "agentVersion",
      "availableDockerImages",
      "availableSerialPorts",
      "availableShells",
      "connectionDescription",
      "connectionTypes",
      "definitionIconStyle",
      "dockerAvailable",
      "embeddedServerActivity",
      "fileCreateNew",
      "fileRanges",
      "fileReplace",
      "fileTruncate",
      "hostAddresses",
      "maxSessions",
      "monitoringSupported",
      "outputFlow",
      "requestCancel",
      "serialPortRescan",
      "sessionFiles",
      "sessionMonitoring",
      "sessionProcesses",
      "sshRawPaths",
      "telnetCommands",
      "toolStreaming",
      "unattendedConnect",
    ]);
    expect(result.capabilities.availableShells).toEqual([]);
    // #7946: an older agent's SSH sessions never get a raw address.
    expect(result.capabilities.sshRawPaths).toBe(false);
    // #9568: an older agent's telnet tabs offer no Send break.
    expect(result.capabilities.telnetCommands).toBe(false);
    expect(result.capabilities.dockerAvailable).toBe(false);
    expect(result.capabilities.agentVersion).toBe("");
    // #4433: an older agent never gets an exclusive create.
    expect(result.capabilities.fileCreateNew).toBe(false);
    // #5021: an older agent cannot store definition icon styles.
    expect(result.capabilities.definitionIconStyle).toBe(false);
    // #5769: an older agent cannot store definition descriptions.
    expect(result.capabilities.connectionDescription).toBe(false);
    // #5069: an older agent keeps its connect-time serial port snapshot.
    expect(result.capabilities.serialPortRescan).toBe(false);
    // #5736: an older agent's crashed uploads restart from zero.
    expect(result.capabilities.fileTruncate).toBe(false);
    // #7361: an older agent's uploads write the destination in place.
    expect(result.capabilities.fileReplace).toBe(false);
    // #7397: an older agent's connects are not cancelled on it.
    expect(result.capabilities.requestCancel).toBe(false);
    // #6086: an older agent's file server address is typed.
    expect(result.capabilities.hostAddresses).toBe(false);
  });

  it("decodes saved definitions with null vs absent optionals", async () => {
    respondWith(agentFixture.listAgentConnections);
    const { connections, folders } = await listAgentConnections("agent-pi");
    const [serial, shell] = connections;

    expect(mockedInvoke).toHaveBeenCalledWith("list_agent_connections", { agentId: "agent-pi" });
    expect(folders).toEqual([]);
    expect(keys(serial)).toEqual([
      "config",
      "description",
      "folderId",
      "icon",
      "iconColor",
      "iconEmoji",
      "id",
      "lastUsedAt",
      "name",
      "persistent",
      "sessionType",
      "sourceFile",
      "terminalOptions",
    ]);
    expect(serial.sessionType).toBe("serial");
    expect(serial.config).toEqual({ port: "/dev/ttyUSB0", baudRate: 115200, dataBits: 8 });
    expect(serial.terminalOptions).toEqual({ fontSize: 12, cursorBlink: false });
    // #5021: the definition's icon colour / emoji.
    expect(serial.iconColor).toBe("teal");
    expect(serial.iconEmoji).toBe("🚀");
    // #5769: the definition's description.
    expect(serial.description).toBe("Lab bench console");
    // #5940: when a session was last created from the definition.
    expect(serial.lastUsedAt).toBe(1767225600000);

    expect(keys(shell)).toEqual(["config", "folderId", "id", "name", "persistent", "sessionType"]);
    expect(shell.folderId).toBeNull();
  });
});

describe("wire contract: settings", () => {
  it("decodes the serialized AppSettings", async () => {
    respondWith(settingsFixture.getSettings);
    const settings = await getSettings();

    expect(mockedInvoke).toHaveBeenCalledWith("get_settings");
    // Lenient enums serialize as their string forms.
    expect(settings.theme).toBe("custom:midnight");
    expect(settings.cursorStyle).toBe("underline");
    expect(settings.restoreLastSessionMode).toBe("always");
    expect(settings.defaultLineEnding).toBe("crlf");
    // Numbers, including a meaningful zero, stay present.
    expect(settings.fontSize).toBe(13);
    expect(settings.lineHeight).toBe(1.5);
    expect(settings.credentialAutoLockMinutes).toBe(0);
    // `default_true` flags are always emitted; an explicit false survives.
    expect(settings.powerMonitoringEnabled).toBe(false);
    expect(settings.warnLargePortScan).toBe(true);
    expect(settings.confirmCloseAttachedTab).toBe(true);
    expect(settings.externalConnectionFiles).toEqual([
      { path: "/home/me/team.json", enabled: false },
    ]);
    expect(settings.fileLanguageMappings).toEqual({ "*.conf": "ini" });
    // Unset `Option` fields are absent, not null.
    for (const absent of ["defaultUser", "defaultShell", "customThemes", "layout"]) {
      expect(settings).not.toHaveProperty(absent);
    }
    // A non-optional nested struct is always present with its defaults.
    expect(settings.updates).toEqual({ autoCheck: true });
    // A key from a newer build survives through the flatten catch-all.
    expect(settings).toHaveProperty("futureSettingFromNewerBuild", { enabled: true });
  });
});

describe("wire contract: workspace load", () => {
  it("decodes the nested layout union and builds tab groups from it", async () => {
    respondWith(workspaceFixture.loadWorkspace);
    const workspace = await loadWorkspace("ws-1");

    expect(mockedInvoke).toHaveBeenCalledWith("load_workspace", { workspaceId: "ws-1" });
    expect(keys(workspace)).toEqual(["description", "id", "name", "tabGroups"]);
    const [main, scratch] = workspace.tabGroups;
    expect(main.layout.type).toBe("split");
    expect(countWorkspaceTabs(main.layout)).toBe(3);
    expect(getWorkspaceLeaves(main.layout)).toHaveLength(3);
    expect(keys(scratch)).toEqual(["layout", "name"]);

    // Resolve the tabs against the other fixtures — saved connections and a
    // connected agent's definitions — exactly as a workspace launch does.
    const { connections, agents } = connectionsFixture.loadConnectionsAndFolders;
    const groups = buildTabGroupsFromWorkspace(
      workspace.tabGroups,
      connections as Parameters<typeof buildTabGroupsFromWorkspace>[1],
      "zsh",
      {
        agents: agents.map((a) => ({ id: a.id, name: a.name, connected: true })),
        definitions: {
          "agent-pi": agentFixture.listAgentConnections.connections.map((d) => ({
            id: d.id,
            name: d.name,
            sessionType: d.sessionType,
            persistent: d.persistent,
            config: d.config as Record<string, unknown>,
          })),
        },
      }
    );

    expect(groups.map((g) => [g.name, g.color])).toEqual([
      ["Main", "#ff8800"],
      ["Scratch", undefined],
    ]);
    const root = groups[0].rootPanel;
    expect(root.type).toBe("split");
    const leaves = collectLeaves(root);
    const [buildTab, inlineTab] = leaves[0].tabs;
    expect(buildTab.title).toBe("build");
    expect(buildTab.connectionType).toBe("ssh");
    expect(buildTab.initialCommand).toBe("make release");
    expect(inlineTab.connectionType).toBe("local");
    const [agentTab] = leaves[1].tabs;
    expect(agentTab.contentType).toBe("terminal");
    expect(agentTab.config).toMatchObject({
      type: "remote-session",
      config: {
        agentId: "agent-pi",
        sessionType: "serial",
        port: "/dev/ttyUSB0",
        baudRate: 115200,
        dataBits: 8,
      },
    });
    // The agent's serial backend reads `port` only (#6970).
    expect("serialPort" in (agentTab.config.config as Record<string, unknown>)).toBe(false);
    expect(collectLeaves(groups[1].rootPanel)[0].tabs[0].connectionType).toBe("local");
  });
});

function collectLeaves(node: PanelNode): Extract<PanelNode, { type: "leaf" }>[] {
  if (node.type === "leaf") return [node];
  return node.children.flatMap(collectLeaves);
}

describe("wire contract: open ports", () => {
  it("decodes ports with null (not absent) owner fields", async () => {
    respondWith(openPortsFixture.networkOpenPorts);
    const listing = await networkOpenPorts();
    // A complete listing carries `partial: null`, not an absent key (#9211).
    expect(keys(listing)).toEqual(["partial", "ports"]);
    expect(listing.partial).toBeNull();
    const [tcp, udp] = listing.ports;

    expect(mockedInvoke).toHaveBeenCalledWith("network_open_ports");
    expect(tcp).toEqual({
      protocol: "TCP",
      localAddr: "127.0.0.1:5432",
      pid: 4242,
      process: "postgres",
    });
    expect(keys(udp)).toEqual(["localAddr", "pid", "process", "protocol"]);
    expect(udp.protocol).toBe("UDP");
    expect(udp.pid).toBeNull();
    expect(udp.process).toBeNull();
  });

  it("decodes the partial marker of a listing without the rights to see everything", async () => {
    respondWith(openPortsFixture.networkOpenPortsPartial);
    const listing = await networkOpenPorts();
    expect(listing.partial).toEqual({
      reason: "otherUsersProcessesHidden",
      user: "deploy",
      hiddenOwners: 3,
    });
  });
});

describe("wire contract: in-app update errors (#6898)", () => {
  it("reads every serialized AppUpdateError as its kind and message", () => {
    const expected: Record<keyof typeof appUpdateFixture, string> = {
      downloadSignature: "signature",
      downloadNetwork: "network",
      manifest: "manifest",
      versionMismatch: "versionMismatch",
      unavailable: "unavailable",
      install: "install",
      restart: "restart",
    };
    for (const [name, wire] of Object.entries(appUpdateFixture)) {
      expect(keys(wire), name).toEqual(["kind", "message"]);
      const read = toAppUpdateError(wire, "install");
      expect(read.kind, name).toBe(expected[name as keyof typeof appUpdateFixture]);
      expect(read.message, name).toBe(wire.message);
    }
  });

  it("passes the download rejection through the wrapper with its kind intact", async () => {
    mockedInvoke.mockRejectedValueOnce(appUpdateFixture.downloadSignature);
    const err = await downloadAppUpdate("0.2.0").catch((e: unknown) => e);
    expect(mockedInvoke).toHaveBeenCalledWith("download_app_update", { expectedVersion: "0.2.0" });
    const read = toAppUpdateError(err, "network");
    expect(read.kind).toBe("signature");
    expect(describeAppUpdateError(read.kind).retryable).toBe(false);
  });

  it("passes the install rejection through the wrapper with its kind intact", async () => {
    mockedInvoke.mockRejectedValueOnce(appUpdateFixture.restart);
    const err = await installAppUpdateAndRestart().catch((e: unknown) => e);
    expect(toAppUpdateError(err, "install").kind).toBe("restart");
  });
});

describe("wire contract: projection snapshot / diff frames", () => {
  it("adopts the subscribe snapshot and applies the backend-computed diff", async () => {
    respondWith(projectionFixture.subscribeSnapshot);
    const client = new ProjectionClient(new TauriTransport("client-1"), "wire-contract");
    await client.start();

    expect(mockedInvoke).toHaveBeenCalledWith(
      "projection_subscribe",
      expect.objectContaining({ region: "wire-contract", clientId: "client-1" })
    );
    expect(client.state).toEqual({
      version: 7,
      view: projectionFixture.subscribeSnapshot.view,
    });

    // The diff arrives on the region channel exactly as the backend emits it.
    expect(channels).toHaveLength(1);
    channels[0].onmessage(projectionFixture.channelDiff);

    // Applied in place — a misread `kind`/`baseVersion`/op would fall back to a
    // resync instead of reaching the expected view.
    expect(mockedInvoke).not.toHaveBeenCalledWith("projection_resync", expect.anything());
    expect(client.state).toEqual({ version: 8, view: projectionFixture.expectedView });
    client.stop();
  });

  it("reads an up-to-date resync as null", async () => {
    respondWith(projectionFixture.resyncCurrent);
    const result = await new TauriTransport("client-1").resync("wire-contract", 8);
    expect(result).toBeNull();
    expect(mockedInvoke).toHaveBeenCalledWith("projection_resync", {
      region: "wire-contract",
      have: 8,
    });
  });
});
