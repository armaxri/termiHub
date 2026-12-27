/**
 * The one row-tooltip recipe (#8199, docs/design-system.md -> "Rows"), run
 * against every sidebar list's real tooltip builder: under the name, the state
 * with its reason once, then at most four fact lines, none repeating another
 * line, the state word or an address. Each list's busiest rows are here, so a
 * list that grows its tooltip past the recipe fails this test.
 */
import { describe, expect, it } from "vitest";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import type { PluginManifest } from "@/types/generated/PluginManifest";
import type { SavedConnection } from "@/types/connection";
import type { SessionHistoryEntry } from "@/types/sessionHistory";
import type { HttpMonitorState } from "@/types/network";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import { fileServerModel, tunnelModel, type ServiceContext } from "@/utils/serviceModel";
import { ROW_TOOLTIP_MAX_FACTS, rowTooltip, rowTooltipProblems } from "@/utils/rowTooltip";
import { serviceRowTooltip } from "@/components/ServiceListItem/serviceRowTooltip";
import { tunnelRowTooltip } from "@/components/ServicesSidebar/tunnelRowTooltip";
import { serverRowTooltip } from "@/components/ServicesSidebar/serverRowTooltip";
import { agentHeaderTooltip } from "@/components/ServicesSidebar/agentHeaderTooltip";
import { monitorRowName, monitorRowTooltip } from "@/components/NetworkTools/monitorRow";
import { pluginRowTooltip } from "@/components/Plugins/pluginPresentation";
import { workspaceRowTooltip } from "@/components/WorkspaceSidebar/WorkspaceListItem";
import { recentSessionRowTooltip } from "@/components/RecentSessionsSidebar/RecentSessionItem";
import { scheduleRowTooltip } from "@/components/Schedules/ScheduleRow";
import { automationRowTooltip } from "@/components/AutomationSidebar/automationRowInfo";
import { agentHeaderTooltipLines } from "@/components/Sidebar/AgentNode/agentHeaderHelpers";
import { blockedMark, wordMark } from "@/components/Sidebar/wordMark";
import { connectionRowTooltip } from "@/components/Sidebar/connectionRowTooltip";

const NOW = 1_700_000_100_000;
const STATS = { bytesSent: 2048, bytesReceived: 8192, activeConnections: 1, totalConnections: 3 };

const CONTEXT: ServiceContext = {
  agents: [{ id: "edge", name: "Build Box", config: { host: "edge.example" } as never }],
  connections: [
    {
      id: "bastion",
      name: "Build Box",
      config: { type: "ssh", config: { host: "build.example" } },
    } as unknown as SavedConnection,
  ],
  networkAddress: "192.168.1.20",
};

function tunnel(over: Partial<TunnelConfig> = {}): TunnelConfig {
  return {
    id: "t",
    name: "Postgres on the production database replica",
    sshConnectionId: "bastion",
    tunnelType: {
      type: "local",
      config: { localHost: "127.0.0.1", localPort: 15432, remoteHost: "db", remotePort: 5432 },
    },
    autoStart: false,
    reconnectOnDisconnect: false,
    ...over,
  };
}

const tunnelIn = (status: TunnelState["status"], over: Partial<TunnelState> = {}) =>
  ({ tunnelId: "t", status, error: "refused", stats: STATS, ...over }) as TunnelState;

function server(over: Partial<EmbeddedServerConfig> = {}): EmbeddedServerConfig {
  return {
    id: "s",
    name: "Firmware images for the lab devices",
    serverType: "http",
    rootDirectory: "/srv/firmware",
    bindHost: "127.0.0.1",
    port: 8080,
    autoStart: true,
    readOnly: true,
    ...over,
  };
}

const serverIn = (status: ServerState["status"]) =>
  ({ serverId: "s", status, error: "refused", stats: STATS }) as ServerState;

/** Every list's busiest rows: name, tooltip lines, and whether a state line leads. */
function rows(): { list: string; name: string; lines: string[]; hasState: boolean }[] {
  const out: { list: string; name: string; lines: string[]; hasState: boolean }[] = [];
  const add = (list: string, name: string, lines: string[], hasState: boolean) =>
    out.push({ list, name, lines, hasState });

  // Services: tunnels of each type, here and on an agent, in each state.
  const tunnels: [string, TunnelConfig][] = [
    ["local", tunnel()],
    ["local with a description", tunnel({ description: "Reaches the DB" })],
    [
      "remote",
      tunnel({
        tunnelType: {
          type: "remote",
          config: {
            remoteHost: "0.0.0.0",
            remotePort: 9000,
            localHost: "localhost",
            localPort: 3000,
          },
        },
      }),
    ],
    [
      "dynamic",
      tunnel({
        tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
      }),
    ],
    [
      "on an agent",
      tunnel({ host: { kind: "agent", agentId: "edge" } as never, startWithConnection: true }),
    ],
  ];
  const tunnelStates: (TunnelState | undefined)[] = [
    undefined,
    tunnelIn("connected", { boundAddress: "127.0.0.1:15432" }),
    tunnelIn("error"),
    tunnelIn("waiting"),
    tunnelIn("notReachable"),
  ];
  for (const [kind, config] of tunnels) {
    for (const state of tunnelStates) {
      const model = tunnelModel(config, state, CONTEXT);
      const extra = { text: "Linked hop is now redundant." };
      add(
        `tunnel ${kind} ${state?.status ?? "stopped"}`,
        model.name,
        serviceRowTooltip(model, tunnelRowTooltip(config), extra),
        true
      );
      add(
        `tunnel ${kind} ${state?.status ?? "stopped"}`,
        model.name,
        serviceRowTooltip(model, tunnelRowTooltip(config)),
        model.state !== "stopped" || model.startsBy !== undefined
      );
    }
  }
  // Services: file servers of each protocol, here and on an agent.
  const servers = [
    server(),
    server({ serverType: "ftp", bindHost: "0.0.0.0", port: 2121, description: "Lab firmware" }),
    server({ serverType: "tftp", port: 6969, readOnly: false }),
    server({ host: { kind: "agent", agentId: "edge" } as never }),
  ];
  for (const config of servers) {
    for (const status of [undefined, "running", "error", "notReachable"] as const) {
      const model = fileServerModel(config, status && serverIn(status), CONTEXT);
      add(
        `file server ${config.serverType} ${status ?? "stopped"}`,
        model.name,
        serviceRowTooltip(model, serverRowTooltip(config)),
        model.state !== "stopped" || model.startsBy !== undefined
      );
    }
  }
  const offline = [tunnelModel(tunnel(), tunnelIn("notReachable"), CONTEXT)];
  add("services agent line", "Build Box", agentHeaderTooltip(offline, false), true);
  add("services agent line, stopping", "Build Box", agentHeaderTooltip(offline, true), true);

  // Network tools: monitors in each state, named and not, here and on an agent.
  const monitor = (over: Partial<HttpMonitorState> = {}, name?: string): HttpMonitorState => ({
    config: {
      id: "m",
      url: "https://api.staging.example.com/v2/health/readiness",
      name,
      description: name ? "Shop health" : undefined,
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 5_000,
    },
    running: true,
    paused: false,
    lastResult: { monitorId: "m", statusCode: 200, latencyMs: 42, ok: true, timestampMs: NOW },
    ...over,
  });
  const failed = {
    monitorId: "m",
    statusCode: null,
    latencyMs: null,
    ok: false,
    error: "connection refused",
    timestampMs: NOW,
  };
  const monitors: HttpMonitorState[] = [
    monitor(),
    monitor({}, "Shop"),
    // Overdue: the last reading is far older than twice the interval.
    monitor({
      lastResult: { monitorId: "m", statusCode: 200, latencyMs: 42, ok: true, timestampMs: 0 },
    }),
    monitor({ lastResult: failed as never }, "Shop"),
    monitor({ running: false, lastResult: failed as never }, "Shop"),
    monitor({ running: false }),
    monitor({ paused: true }, "Shop"),
    monitor({ status: "notReachable", reason: "Its agent is not connected" } as never, "Shop"),
  ];
  for (const m of monitors) {
    for (const runsOn of [undefined, "Build Box"]) {
      const lines = monitorRowTooltip(m, NOW, runsOn);
      add(`monitor ${m.config.name ?? "unnamed"}`, monitorRowName(m), lines, lines !== null);
    }
  }

  // Plugins: at rest, with a mark, with an update beside the mark.
  const manifest = {
    id: "sandbox-probe",
    name: "Sandbox Probe",
    version: "1.0.0",
    author: "termiHub system tests",
    description: "Fixture plugin for the sandbox",
    license: "MIT",
    apiVersion: "1.0",
    platforms: ["linux"],
    permissions: [],
    extensions: {},
  } as unknown as PluginManifest;
  add("plugin at rest", manifest.name, pluginRowTooltip(manifest, { typeName: "Terminal" }), true);
  add(
    "plugin failed with an update",
    manifest.name,
    pluginRowTooltip(manifest, {
      typeName: "Terminal",
      mark: { kind: "error", text: "Failed · the library did not load" },
      updateAvailable: true,
    }),
    true
  );
  add(
    "plugin update mark",
    manifest.name,
    pluginRowTooltip(manifest, {
      typeName: "Terminal",
      mark: { kind: "update", text: "Update available" },
      updateAvailable: true,
    }),
    true
  );

  // Workspaces: the open one with a description and groups.
  const workspace = {
    id: "w",
    name: "Morning",
    description: "Morning layout",
    connectionCount: 4,
    groupCount: 2,
  };
  add("workspace active", workspace.name, workspaceRowTooltip(workspace, { active: true }), true);
  add("workspace", workspace.name, workspaceRowTooltip(workspace), false);

  // Recent: pinned, used often and saved.
  const entry: SessionHistoryEntry = {
    dedupKey: "ssh:admin@prod:22",
    title: "admin@prod",
    connectionType: "ssh",
    config: { type: "ssh", config: { host: "prod", username: "admin", port: 22 } },
    firstUsed: 0,
    lastUsed: NOW,
    useCount: 5,
    pinned: true,
    promoted: true,
  } as SessionHistoryEntry;
  add("recent pinned", entry.title, recentSessionRowTooltip(entry), true);

  // Schedules: off, cannot run, its last run failed.
  add(
    "schedule",
    "Nightly",
    scheduleRowTooltip({
      description: "Smoke-tests the build",
      state: "Off",
      rule: "Every day at 09:00",
      what: "Deploy on prod",
      blocked: "Its connection was deleted. Choose another connection.",
      last: "Last run failed (today 09:00)",
    }),
    true
  );

  // Automations: a macro typing many lines, a running workflow, one switched off.
  const run = {
    id: "r",
    automationId: "a",
    automationName: "Deploy",
    startedAt: "2026-11-24T10:00:00Z",
    endedAt: "2026-11-24T10:00:01Z",
    status: "completed",
    stepsCompleted: 1,
    total: 1,
    origin: "manual",
    targetLabels: ["web-1"],
    targetCount: 1,
  } as AutomationRun;
  const macro = {
    id: "a",
    name: "Release",
    description: "Checks the release",
    tags: ["ops", "release"],
    steps: [
      {
        kind: "type-keys",
        chunks: ["git pull\r", "make\r", "make test\r", "make deploy\r"].map((data) => ({
          data,
          delayMs: 0,
        })),
        timing: "recorded",
        recorded: true,
      },
    ],
    triggers: [{ kind: "hotkey", binding: "Ctrl+Alt+R" }],
    createdAt: "",
    updatedAt: "",
  } as unknown as Automation;
  const names = (id: string) => ({ c1: "prod" })[id];
  add("macro", macro.name, automationRowTooltip(macro, names, { lastRun: run }), false);
  add(
    "workflow running",
    macro.name,
    automationRowTooltip(macro, names, {
      state: "Running",
      progress: "in bash, step 2 of 5",
      triggers: "Triggers on · Matching output in prod",
      nextRun: "Next run Fri 09:00",
      lastRun: run,
    }),
    true
  );
  add(
    "workflow off",
    macro.name,
    automationRowTooltip(macro, names, {
      state: "Triggers off · Matching output in prod. They do not start it. You can still run it.",
      triggers: "Triggers off · Matching output in prod",
      lastRun: run,
    }),
    true
  );

  // Held back (#8200): "Blocked · …" as its mark, or as a note under another mark.
  const held = blockedMark("Automations are switched off in Settings.").text;
  add(
    "blocked",
    macro.name,
    automationRowTooltip(macro, names, { state: held, lastRun: run }),
    true
  );
  add(
    "blocked while running",
    macro.name,
    automationRowTooltip(macro, names, { state: "Running", notes: [held], lastRun: run }),
    true
  );

  // Connections and Favorites (#8229): the busiest saved connection, a plugin
  // one its plugin is missing for, and a favorite saved on an agent offline.
  add(
    "connection",
    "Build Box",
    connectionRowTooltip({
      type: "ssh",
      config: { host: "build.example.com", username: "deploy", port: 2222 },
      jumpHosts: [{ host: "bastion.example.com" } as never, { host: "edge" } as never],
      folder: "Work / Infra",
      connectLine: "When it connects: runs “Nightly cleanup”",
    }),
    false
  );
  add(
    "connection unavailable",
    "kube",
    connectionRowTooltip({
      type: "plugin:acme:k8s",
      config: { host: "k8s.example.com" },
      state: "Unavailable · Plugin “acme” is not installed",
    }),
    true
  );
  add(
    "agent favorite offline",
    "bench shell",
    connectionRowTooltip({ type: "shell", config: {}, state: "Not connected", agentName: "Lab" }),
    true
  );

  // Connections: a remote agent's header (#8251): its mark's words, then
  // its description, address and version.
  const agent = {
    name: "Build Box",
    description: "Lab bench",
    config: { host: "build.example", port: 22, username: "ci" } as never,
  };
  for (const [state, mark] of [
    ["connected", "Connected"],
    ["connecting", "Connecting"],
    ["offline", wordMark("treeRow.mark.offline", "Agent not installed").text],
    ["failed", "Connection failed"],
    [
      "update due",
      "Update available · Unverified: installed from a file termiHub could not check.",
    ],
  ] as const) {
    const [agentName, ...agentLines] = agentHeaderTooltipLines(agent, mark, "0.9.0");
    add(`remote agent ${state}`, agentName, agentLines, true);
  }
  return out;
}

describe("the row-tooltip recipe (#8199)", () => {
  it.each(rows().map((row) => [row.list, row] as const))(
    "%s: state once, at most four facts, nothing said twice",
    (_list, { name, lines, hasState }) => {
      expect(rowTooltipProblems(name, lines, { hasState })).toEqual([]);
    }
  );

  it('says a held-back row\'s state as "Blocked · …" (#8200)', () => {
    const held = blockedMark("Automations are switched off in Settings.").text;
    expect(held.startsWith("Blocked · ")).toBe(true);
  });

  it("leaves out empty parts and a fact the state or an earlier fact already says", () => {
    expect(
      rowTooltip({
        state: "Offline · Its agent is not connected",
        facts: ["", null, "Its agent is not connected", "Runs on agent X", "runs on agent x"],
      })
    ).toEqual(["Offline · Its agent is not connected", "Runs on agent X"]);
  });

  it("fails what the 12-line tunnel tooltip and the twice-overdue monitor said", () => {
    const tunnelLines = [
      "Reach db through Build Box",
      "Running",
      "localhost:15432 · only this computer",
      "Local (ssh -L) · localhost:15432 → db:5432",
      "Use something on the SSH server's side as if it ran here.",
      "Via Build Box",
      "Runs on this computer",
      "Starts only when you start it.",
      "1 connection now, 3 in all · sent 2.0 KB · received 8.0 KB",
    ];
    const problems = rowTooltipProblems("Postgres", tunnelLines);
    expect(problems.join("\n")).toContain(`more than ${ROW_TOOLTIP_MAX_FACTS}`);
    expect(problems.join("\n")).toContain("localhost:15432");
    expect(problems.join("\n")).toContain("Via Build Box");
    expect(
      rowTooltipProblems(
        "api",
        ["Overdue", "Overdue: last check was more than 2× the 30s interval ago"],
        { hasState: true }
      ).join("\n")
    ).toMatch(/Overdue/);
    expect(rowTooltipProblems("Shop", ["Shop", "GET every 30s"])).toEqual([
      "“Shop” repeats the name",
    ]);
  });
});
