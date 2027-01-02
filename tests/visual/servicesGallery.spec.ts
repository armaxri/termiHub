/**
 * One named screenshot per service state and kind (#6028), at the minimum window
 * and the usual one, in dark and light, for a usability review by someone who did
 * not build them.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts servicesGallery`.
 * The shots land in `test-results/screens/services/`, named
 * `<surface>--<state>--<window>--<theme>.png`, with `index.json` beside them: what the
 * user wants to do in each. Every shot is audited for layout, and every row is
 * checked: nothing on it is cut, its state is a word and not only a colour, and
 * the address is there exactly while it runs.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { expectStatusRow } from "./footStatusRow";
import { auditLayout } from "./layoutAudit";
import { busyRestRows, selectedRestRows } from "./sharedRowAudit";
import { middleEllipsisProblems } from "./middleEllipsisAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "services");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;

/** Every state, and what the user wants to do there. */
const STATES = {
  "services--filled": "Tunnels and file servers together: which work right now, which need you?",
  "services--agent-offline": "An agent with five services is gone: what about them, and what now?",
  "services--closed": "Only the file servers matter now.",
  "services--new-menu": "You want to reach a database behind a server: start.",
  "services--new-tunnel": "The tunnel's editor after choosing what it is for.",
  "services--search": "Find the service that uses port 15003.",
  "services--search-word": 'Search for what it is: "file server".',
  "services--only-errors": "You pressed the errors: what is wrong, and how to see all again?",
  "services--stop-all": "Stop everything before you leave: what is cut off?",
  "services--open-connections": "What runs right now, of everything: stop the services?",
  "services--open-connections-why": "Some services fail: can you fix them from here?",
  "services--quit": "You quit while someone downloads: what stops?",
  "services--nothing": "You searched for something that is not there.",
  "services--empty": "There is no service yet: what is this for, and make one.",
  "services--palette": "Find the tunnels from the command palette.",
  "services--narrow": "The narrowest sidebar, both kinds.",
  "services--folders": "Your tunnels in folders: find the shop's, and what is in the closed one.",
  "services--kinds": "Which is the HTTP share, which the TFTP server, which the SOCKS proxy?",
  "tunnels--stopped": "Find the tunnel you need and start it.",
  "tunnels--starts-by-itself": "Which stopped tunnels come back by themselves, and when?",
  "tunnels--waiting": "Two tunnels have not started yet: why, and will they?",
  "tunnels--starting": "A tunnel was just started: is it there yet?",
  "tunnels--running": "The tunnel runs: what do you type to use it?",
  "tunnels--restart-to-apply":
    "You saved a new port for a running tunnel: which address works now, and how to apply it?",
  "tunnels--reconnecting": "The connection dropped: what happens now?",
  "tunnels--reconnecting-last": "It has tried nine times: what happens after this one?",
  "tunnels--stopping": "Stop was pressed while the agent is away: is it stopped?",
  "tunnels--error": "A tunnel did not start: why, and what now?",
  "tunnels--why": "Each tunnel failed for another reason: what does each need?",
  "tunnels--bind":
    "One tunnel wants port 80, one an address this computer no longer has: why, and what now?",
  "tunnels--needs-connection": "A connection was deleted: what about its tunnel?",
  "tunnels--not-reachable": "The agent is gone: does the tunnel still run?",
  "tunnels--on-agent": "Tunnels on other machines: where can you use each?",
  "tunnels--chained": "A hop to this computer: does localhost work, and if not, what now?",
  "tunnels--chained-working": "A hop to this computer: does localhost work?",
  "tunnels--wide": "Tunnels that others can use: who, and where?",
  "tunnels--mixed-error": "Show only what has an error.",
  "tunnels--mixed": "Fifteen tunnels: which work right now, which need you?",
  "tunnels--tooltip": "What exactly does this tunnel do?",
  "tunnels--stop": "Stop a tunnel that is in use: what happens?",
  "tunnels--delete": "Delete a running tunnel: what happens?",
  "tunnels--edit": "Change the port of a tunnel.",
  "tunnels--narrow":
    "The narrowest sidebar, long names: two lines at most, the whole name on hover.",
  "tunnels--hover": "Change, copy or delete a running tunnel.",
  "tunnels--menu": "The same, from its menu.",
  "servers--shared": "A folder you shared for now: how long does it stay?",
  "servers--stopped": "Find the folder you share and start it.",
  "servers--waiting": "Two servers have not started yet: why, and will they?",
  "servers--starting": "A server was just started: is it there yet?",
  "servers--running": "The server runs: what do you tell the other person?",
  "servers--restart-to-apply":
    "You opened a running server to the network and saved: who reaches it now, and how to apply it?",
  "servers--open": "Servers for others: what do you tell them, and who can upload?",
  "servers--open-unknown": "A server for the network, and no network: what do you tell them?",
  "servers--stopping": "Stop was pressed while the agent is away: is it stopped?",
  "servers--error": "A server did not start: why, and what now?",
  "servers--not-reachable": "The agent is gone: does the server still run?",
  "servers--on-agent": "Servers on other machines: where can others open each?",
  "servers--narrow":
    "The narrowest sidebar, long names: two lines at most, the whole name on hover.",
  "servers--hover": "Open, change or delete a running server.",
  "servers--menu": "The same, from its menu.",
  "servers--mixed": "Fifteen servers: which work right now, which need you?",
  "servers--tooltip": "What exactly does this server share?",
  "servers--stop": "Stop a server while somebody downloads: what happens?",
  "servers--delete": "Delete a running server: what happens?",
  "servers--why": "Each server failed for another reason: what does each need?",
  "tunnel-editor--local": "Reach a database behind a server.",
  "tunnel-editor--remote": "Let a server reach your web app.",
  "tunnel-editor--dynamic": "Browse as if you were on the server's network.",
  "tunnel-editor--open": "The whole network may use your tunnel: do you see what that means?",
  "tunnel-editor--open-remote": "Colleagues of the server may reach your web app.",
  "tunnel-editor--missing": "Saving did nothing: what is missing?",
  "tunnel-editor--agent": "The tunnel runs on another machine: how do you use it here?",
  "tunnel-editor--kinds": "You took the wrong kind: change it.",
  "tunnel-editor--path": "Which way does it go?",
  "tunnel-editor--edit": "Change the port of a running tunnel.",
  "tunnel-editor--privileged": "Port 80 on Linux: will it open, and can you still save?",
  "tunnel-editor--port-taken": "The port you typed is one of your file servers': what now?",
  "tunnel-editor--port-taken-dynamic": "The proxy's port is one of your file servers': what now?",
  "server-editor--http": "Make a folder open in a browser.",
  "server-editor--ftp": "Share a folder to upload and download files.",
  "server-editor--tftp": "Make a server that gives firmware to a switch.",
  "server-editor--port-taken": "The port you typed is one of your other servers'.",
  "server-editor--privileged": "An HTTP server on port 80 on Linux: will it open?",
  "server-editor--share":
    "You shared a folder from the file browser: who gets it, and for how long?",
  "server-editor--missing": "Saving did nothing: what is missing?",
  "server-editor--warning": "Others may upload without a password: do you see what that means?",
  "server-editor--sign-in": "Only people with the password may open it.",
  "server-editor--address": "It should be open on one address only.",
  "server-editor--agent": "The folder is on another machine.",
  "server-editor--agent-addresses": "Open it on one address of that machine: which ones are there?",
  "server-editor--agent-offline": "That machine's agent is offline: how do you give its address?",
  "server-editor--kinds": "You took the wrong kind: change it.",
  "server-editor--edit": "Change the port of a running server.",
  "server-editor--unsaved": "You closed the tab with changes in it.",
  "activity--tunnel": "A tunnel runs: since when, how do you use it, how much went through?",
  "activity--tunnel-reconnecting": "The connection dropped: what has it tried so far?",
  "activity--tunnel-error": "It gave up: why, and what now?",
  "activity--tunnel-stopped": "It is stopped: what happened before?",
  "activity--server": "Who uses the server right now?",
  "activity--server-nobody": "Does anybody use the server?",
  "activity--server-unavailable": "The log cannot be read: does the server run, and what now?",
  "activity--log-full": "It changed many times: what happened last?",
  "activity--old-agent": "It runs on an old agent: what can you see?",
  "activity--path": "The server did not answer: where on the way did it fail?",
  "connection--tunnels": "Editing Build Box: which tunnels go through it, and do they run?",
  "connection--tunnels-empty": "Editing Build Box: no tunnel goes through it yet. Make one.",
  "activity--target-refused": "It runs, but the database refuses: what is wrong?",
} as const;
type State = keyof typeof STATES;

const ON_EDGE = { kind: "agent", agentId: "agent-edge" };
/**
 * The agent that is online: what runs on an agent runs here, what cannot tell
 * waits on the offline gateway, so no picture shows one agent both ways (#6117).
 */
const ON_LAB = { kind: "agent", agentId: "agent-lab" };
const STATS = { bytesSent: 2048, bytesReceived: 8192, activeConnections: 1, totalConnections: 3 };

/** The sentences the backend writes (app/src-tauri/src/agent_service.rs). */
const WHY = {
  agent: "Starts when its agent connects. Waits until 14:32; after that, start it yourself.",
  store:
    "Starts when you unlock saved passwords. Waits until 14:32; after that, start it yourself.",
  stopping:
    "Its agent is not connected. It may still run there; it will be stopped when the agent is back.",
  expired: "Not started: its agent was not connected within 30 minutes.",
  port: (port: number) => `Port ${port} is already in use on this computer.`,
  ssh: "Build Box refused the connection. Is its SSH server running?",
  away: "Its agent is not connected. It may still run there; termiHub cannot tell.",
  silent: "Its agent did not answer the start. It may run there; termiHub keeps asking.",
  reconnecting: "Connection lost. Try 3 of 10 at 14:32:08.",
  last: "Connection lost. Try 10 of 10 at 14:32:08, then start it yourself.",
};
/** What goes with each, as the backend sends it. */
const AGENT = { cause: "agentOffline" };
const SILENT = { cause: "agentSilent" };
const STORE = { cause: "storeLocked" };
const PORT = { cause: "portInUse" };
const SSH = { cause: "connection" };

type Fields = Record<string, unknown>;

interface Row {
  id: string;
  name: string;
  type?: string;
  status: string;
  error?: string;
  over?: Fields;
  state?: Fields;
}

const LISTEN = { localHost: "127.0.0.1", localPort: 15432 };
const TUNNEL_TYPES: Record<string, unknown> = {
  local: { type: "local", config: { ...LISTEN, remoteHost: "db", remotePort: 5432 } },
  remote: {
    type: "remote",
    config: { remoteHost: "localhost", remotePort: 9000, localHost: "localhost", localPort: 3000 },
  },
  dynamic: { type: "dynamic", config: { ...LISTEN, localPort: 1080 } },
};

/** The three tunnel types in one status. */
const tunnelsIn = (status: string, error?: string, over?: Fields, state?: Fields): Row[] => [
  { id: "db", name: "Shop database", type: "local", status, error, over, state },
  { id: "web", name: "Show my web app", type: "remote", status, error, over, state },
  { id: "proxy", name: "Browse the office network", type: "dynamic", status, error, over, state },
];

/** The three kinds of file server in one status. */
const serversIn = (status: string, error?: string, over?: Fields, state?: Fields): Row[] => [
  { id: "web", name: "Release builds", type: "http", status, error, over, state },
  {
    id: "scans",
    name: "Scanner inbox",
    type: "ftp",
    status,
    error,
    // Scanners put files there, after signing in.
    over: {
      readOnly: false,
      ftpAuth: { type: "credentials", username: "scan", password: "" },
      ...over,
    },
    state,
  },
  { id: "boot", name: "Switch firmware", type: "tftp", status, error, over, state },
];

function data(tunnels: Row[], servers: Row[]): NonNullable<VisualScenario["serviceData"]> {
  const states = (rows: Row[], idKey: string) =>
    Object.fromEntries(
      rows.map(({ id, status, error, state }) => [
        id,
        { [idKey]: id, status, error, stats: STATS, ...state },
      ])
    );
  return {
    tunnels: {
      tunnels: tunnels.map(({ id, name, type, over }) => ({
        id,
        name,
        sshConnectionId: "Work/Build Box",
        tunnelType: TUNNEL_TYPES[type ?? "local"],
        autoStart: false,
        reconnectOnDisconnect: false,
        ...over,
      })),
      states: states(tunnels, "tunnelId"),
    },
    services: {
      servers: servers.map(({ id, name, type, over }) => ({
        id,
        name,
        serverType: type ?? "http",
        rootDirectory: "/srv/share",
        bindHost: "127.0.0.1",
        port: { http: 8080, ftp: 2121, tftp: 6969 }[type ?? "http"],
        autoStart: false,
        readOnly: true,
        ...over,
      })),
      states: states(servers, "serverId"),
    },
  };
}

const LONG = "Postgres on the production database replica in Frankfurt";
/** An id-like name: no spaces, it takes two lines at its joints (#6469). */
const LONG_ID = "grafana-prod-eu-central-1_metrics-exporter.internal/v2-readiness-probe";
const WIDE = (port: number): Fields => ({
  tunnelType: {
    type: "local",
    config: { localHost: "0.0.0.0", localPort: port, remoteHost: "db", remotePort: 5432 },
  },
});
const onPort = (port: number, remoteHost = "db"): Fields => ({
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: port, remoteHost, remotePort: 5432 },
  },
});

/** Fifteen names an administrator may have, most of them fine. */
const MIXED_NAMES = [
  "Orders database",
  "Grafana",
  "Kibana",
  "Office proxy",
  "Jenkins",
  "Wiki",
  "Build cache",
  "Customer portal",
  "Reporting database",
  "Mail relay",
  "Printer admin page",
  "Backup status",
  "Staging shop",
  "Legacy ERP",
  "Switch console",
];

/** The state of the nth of fifteen. */
function mixed(index: number, running: string, stopped: string): Partial<Row> {
  switch (index) {
    case 2:
      return { status: "error", error: WHY.port(15002), state: PORT };
    case 5:
      return { status: "waiting", error: WHY.store, state: STORE };
    case 8:
      return { status: "notReachable", error: WHY.away, over: { host: ON_EDGE }, state: AGENT };
    case 11:
      return { status: running, over: { host: ON_LAB } };
    default:
      return { status: index % 3 === 1 ? stopped : running };
  }
}

const MIXED_TUNNELS: Row[] = MIXED_NAMES.map((name, index) => {
  const row = mixed(index, "connected", "disconnected");
  return {
    id: `m${index}`,
    name,
    type: "local",
    status: "disconnected",
    ...row,
    over: {
      ...onPort(15000 + index, name.toLowerCase().split(" ").pop()),
      ...row.over,
    },
  };
});
/** File servers are named for what they share, by kind: no "Kibana · TFTP" (#6117). */
const MIXED_SERVER_NAMES: Record<string, string[]> = {
  http: ["Release builds", "Manuals", "Screenshots", "Test reports", "Logs"],
  ftp: ["Scanner inbox", "Camera uploads", "Partner drop", "Printer jobs", "Old NAS"],
  tftp: ["Switch firmware", "Phone configs", "PXE boot", "Router backups", "Access points"],
};
const MIXED_SERVERS: Row[] = MIXED_NAMES.map((_, index) => {
  const row = mixed(index, "running", "stopped");
  const type = ["http", "ftp", "tftp"][index % 3];
  return {
    id: `m${index}`,
    name: MIXED_SERVER_NAMES[type][Math.floor(index / 3)],
    type,
    status: "stopped",
    ...row,
    over: { port: 15000 + index, ...row.over },
  };
});

/** A tunnel that runs while its target refuses (#6028, slice 10). */
const REFUSING = {
  stats: { ...STATS, refused: 3, lastRefusedMs: new Date(2026, 10, 26, 14, 20).getTime() },
};
/** Each cause of slice 10 once, as the backend writes it. */
const WHY_ROWS: Row[] = [
  {
    id: "db",
    name: "Shop database",
    status: "error",
    error: "Build Box refused the sign-in.",
    state: { cause: "signInRefused" },
  },
  {
    id: "silent",
    name: "Metrics",
    status: "error",
    error: "Build Box did not answer in time.",
    state: { cause: "serverSilent" },
  },
  {
    id: "key",
    name: "Grafana",
    status: "error",
    error: "The host key of Build Box is not trusted. It may have changed.",
    state: { cause: "hostKeyUntrusted" },
  },
  {
    id: "web",
    name: "Show my web app",
    type: "remote",
    status: "error",
    error: "Build Box did not allow port 9000.",
    state: { cause: "remotePortRefused" },
  },
  { id: "refusing", name: "Orders database", status: "connected", state: REFUSING },
];

const TUNNEL_ROWS: Partial<Record<State, Row[]>> = {
  "tunnels--why": WHY_ROWS,
  // A bind on this computer that is neither taken nor refused by a server (#10149).
  "tunnels--bind": [
    {
      id: "web80",
      name: "Shop website",
      status: "error",
      error: "Port 80 needs administrator rights on this computer.",
      over: onPort(80, "shop"),
      state: { cause: "portPrivileged", freePort: 8080 },
    },
    {
      id: "gone",
      name: "Grafana",
      status: "error",
      error: "This computer no longer has the address 192.168.1.20.",
      over: {
        tunnelType: {
          type: "local",
          config: {
            localHost: "192.168.1.20",
            localPort: 13000,
            remoteHost: "grafana",
            remotePort: 3000,
          },
        },
      },
      state: { cause: "addressGone" },
    },
  ],
  "tunnels--stopped": tunnelsIn("disconnected"),
  // How each starts, after "Stopped" (#6776).
  "tunnels--starts-by-itself": [
    { id: "db", name: "Shop database", status: "disconnected", over: { autoStart: true } },
    {
      id: "web",
      name: "Show my web app",
      type: "remote",
      status: "disconnected",
      over: { startWithConnection: true },
    },
    {
      id: "proxy",
      name: "Browse the office network",
      type: "dynamic",
      status: "disconnected",
      over: { autoStart: true, startWithConnection: true },
    },
  ],
  "tunnels--waiting": [
    ...tunnelsIn("waiting", WHY.agent, { host: ON_EDGE }, AGENT).slice(0, 1),
    { id: "bastion", name: "Behind a bastion", status: "waiting", error: WHY.store, state: STORE },
  ],
  "tunnels--starting": tunnelsIn("connecting"),
  "tunnels--running": tunnelsIn("connected"),
  // Saved with 15433 while it listens on 15432 (#6774).
  "tunnels--restart-to-apply": [
    {
      id: "db",
      name: "Shop database",
      status: "connected",
      over: onPort(15433),
      state: { boundAddress: "127.0.0.1:15432", restartPending: true },
    },
    ...tunnelsIn("connected").slice(1, 2),
  ],
  "tunnels--reconnecting": tunnelsIn("reconnecting", WHY.reconnecting),
  "tunnels--reconnecting-last": tunnelsIn("reconnecting", WHY.last).slice(0, 1),
  "tunnels--stopping": tunnelsIn("stopping", WHY.stopping, { host: ON_EDGE }, AGENT),
  "tunnels--error": [
    ...tunnelsIn("error", WHY.ssh, undefined, SSH).slice(0, 1),
    {
      id: "late",
      name: "Metrics",
      status: "error",
      error: WHY.expired,
      over: { host: ON_EDGE },
      state: AGENT,
    },
    {
      id: "taken",
      name: "Grafana",
      status: "error",
      error: WHY.port(13000),
      over: onPort(13000),
      state: PORT,
    },
  ],
  // Through a connection that is gone, not through Build Box, which the sidebar lists (#6117).
  "tunnels--needs-connection": tunnelsIn("missingConnection", undefined, {
    sshConnectionId: "Work/Old jump host",
  }),
  "tunnels--not-reachable": [
    ...tunnelsIn("notReachable", WHY.away, { host: ON_EDGE }, AGENT).slice(0, 2),
    {
      id: "un",
      name: "Grafana",
      status: "notReachable",
      error: WHY.silent,
      over: { host: ON_EDGE },
      state: SILENT,
    },
  ],
  "tunnels--on-agent": [
    {
      id: "there",
      name: "Only on the lab Pi",
      status: "connected",
      over: { host: ON_LAB },
      state: { boundAddress: "127.0.0.1:15432", reachableFrom: "agentOnly" },
    },
    {
      id: "lan",
      name: "For its network",
      status: "connected",
      over: { host: ON_LAB },
      state: { boundAddress: "0.0.0.0:15432", reachableFrom: "agentLan" },
    },
    { id: "here", name: "On this computer", status: "connected", over: onPort(15433) },
  ],
  "tunnels--chained": [
    {
      id: "parent",
      name: "Shop database",
      status: "connected",
      over: { host: ON_LAB },
    },
    {
      id: "hop",
      name: "Shop database (hop on this computer)",
      status: "error",
      error: WHY.port(15432),
      over: { companionOf: "parent" },
      state: PORT,
    },
  ],
  "tunnels--chained-working": [
    { id: "parent", name: "Shop database", status: "connected", over: { host: ON_LAB } },
    {
      id: "hop",
      name: "Shop database (hop on this computer)",
      status: "connected",
      over: { companionOf: "parent" },
    },
  ],
  "tunnels--wide": [
    { id: "lan", name: "For the office", status: "connected", over: WIDE(15432) },
    {
      id: "unknown",
      name: "On a removed agent",
      status: "connected",
      over: { host: { kind: "agent", agentId: "agent-gone" }, ...WIDE(15433) },
    },
  ],
  "tunnels--mixed": MIXED_TUNNELS,
  "tunnels--mixed-error": MIXED_TUNNELS,
  "tunnels--tooltip": tunnelsIn("connected"),
  "tunnels--stop": tunnelsIn("connected"),
  "tunnels--delete": tunnelsIn("connected"),
  "tunnels--edit": tunnelsIn("disconnected"),
  "tunnels--narrow": [
    {
      id: "l1",
      name: LONG,
      status: "connected",
      over: { host: ON_LAB, description: "Read only" },
    },
    {
      id: "l2",
      name: LONG,
      status: "notReachable",
      error: WHY.away,
      over: { host: ON_EDGE },
      state: AGENT,
    },
    { id: "l3", name: "Proxy", type: "dynamic", status: "connected" },
    { id: "l4", name: LONG_ID, status: "connected", over: { host: ON_LAB } },
  ],
  "tunnels--hover": tunnelsIn("connected"),
  "tunnels--menu": tunnelsIn("connected"),
};
const SERVER_ROWS: Partial<Record<State, Row[]>> = {
  "servers--why": [
    {
      id: "web",
      name: "Release builds",
      type: "http",
      status: "error",
      error: "The folder /srv/share does not exist.",
      state: { cause: "folderMissing" },
    },
    {
      id: "boot",
      name: "Switch firmware",
      type: "tftp",
      status: "error",
      // The backend's words name the agent's machine (#9038).
      error:
        "The folder ~/firmware does not exist on Raspberry Pi in the lab behind the office firewall.",
      over: { host: ON_LAB },
      state: { cause: "folderMissing" },
    },
    {
      id: "scans",
      name: "Scanner inbox",
      type: "ftp",
      status: "error",
      error: "Port 2121 is already in use on Raspberry Pi in the lab behind the office firewall.",
      over: { host: ON_LAB },
      state: { cause: "portInUse" },
    },
  ],
  "servers--stopped": serversIn("stopped"),
  "servers--shared": [
    {
      id: "shared",
      name: "Builds",
      type: "http",
      status: "running",
      over: { temporary: true, rootDirectory: "/home/ann/Builds", port: 8081 },
    },
    ...serversIn("running").slice(0, 1),
  ],
  "servers--waiting": [
    ...serversIn("waiting", WHY.agent, { host: ON_EDGE }, AGENT).slice(0, 1),
    { id: "pw", name: "With a password", status: "waiting", error: WHY.store, state: STORE },
  ],
  "servers--starting": serversIn("starting"),
  // Saved for the network on 8090 while it listens on 8080 for this computer (#6774).
  "servers--restart-to-apply": [
    {
      id: "web",
      name: "Release builds",
      status: "running",
      over: { bindHost: "0.0.0.0", port: 8090 },
      state: { boundAddress: "127.0.0.1:8080", restartPending: true },
    },
    ...serversIn("running").slice(2),
  ],
  "servers--running": [
    ...serversIn("running"),
    {
      id: "wide",
      name: "For the team",
      status: "running",
      over: { bindHost: "0.0.0.0", port: 8081 },
    },
  ],
  "servers--open": [
    {
      id: "web",
      name: "Release builds",
      status: "running",
      over: { bindHost: "0.0.0.0" },
    },
    {
      id: "in",
      name: "Scanner inbox",
      type: "ftp",
      status: "running",
      over: { bindHost: "0.0.0.0", readOnly: false, ftpAuth: { type: "anonymous" } },
    },
    {
      id: "pw",
      name: "Contractor upload",
      type: "ftp",
      status: "running",
      over: {
        bindHost: "0.0.0.0",
        port: 2122,
        readOnly: false,
        ftpAuth: { type: "credentials", username: "c", password: "" },
      },
    },
    {
      id: "boot",
      name: "Switch backup",
      type: "tftp",
      status: "running",
      over: { bindHost: "0.0.0.0", readOnly: false, host: ON_LAB },
    },
  ],
  "servers--open-unknown": [
    { id: "web", name: "Release builds", status: "running", over: { bindHost: "0.0.0.0" } },
  ],
  "servers--stopping": serversIn("stopping", WHY.stopping, { host: ON_EDGE }, AGENT),
  "servers--error": [
    {
      id: "web",
      name: "Release builds",
      status: "error",
      error: WHY.port(8080),
      state: PORT,
    },
    {
      id: "scans",
      name: "Scanner inbox",
      type: "ftp",
      status: "error",
      error: WHY.expired,
      over: { host: ON_EDGE },
      state: AGENT,
    },
  ],
  "servers--not-reachable": [
    ...serversIn("notReachable", WHY.away, { host: ON_EDGE }, AGENT).slice(0, 2),
    {
      id: "un",
      name: "Docs",
      status: "notReachable",
      error: WHY.silent,
      over: { host: ON_EDGE },
      state: SILENT,
    },
  ],
  "servers--on-agent": [
    { id: "there", name: "Only on the lab Pi", status: "running", over: { host: ON_LAB } },
    {
      id: "lan",
      name: "For its network",
      status: "running",
      over: { host: ON_LAB, bindHost: "0.0.0.0" },
    },
    { id: "here", name: "On this computer", status: "running", over: { port: 8081 } },
  ],
  "servers--mixed": MIXED_SERVERS,
  "servers--tooltip": serversIn("running"),
  "servers--stop": serversIn("running"),
  "servers--delete": serversIn("running"),
  "servers--narrow": [
    { id: "l1", name: LONG, status: "running", over: { host: ON_LAB, description: "Read only" } },
    {
      id: "l2",
      name: LONG,
      status: "notReachable",
      error: WHY.away,
      over: { host: ON_EDGE },
      state: AGENT,
    },
    { id: "l3", name: "Boot", type: "tftp", status: "running", over: { bindHost: "0.0.0.0" } },
    { id: "l4", name: LONG_ID, status: "running", over: { host: ON_LAB } },
  ],
  "servers--hover": serversIn("running"),
  "servers--menu": serversIn("running"),
};

const request = (seq: number, client: string, path: string, bytes: number, status = "200") => ({
  seq,
  // After it started at 14:20 that day (#6117: no request before the start).
  timestamp: new Date(2026, 10, 26, 14, 21 + seq, 12).toISOString(),
  client,
  method: "GET",
  path,
  status,
  success: status === "200",
  bytes,
  durationMs: 12 * seq,
});
const NO_REQUESTS = {
  entries: [],
  latestSeq: 0,
  epoch: 0,
  dropped: 0,
  capacity: 500,
  stats: {
    activeConnections: 0,
    totalConnections: 0,
    bytesSent: 0,
    bytesReceived: 0,
    totalRequests: 0,
    errors: 0,
    topPaths: [],
    topClients: [],
    currentTransfers: [],
  },
};
/**
 * Three clients, and one of them downloads. Two requests failed: one with
 * nothing more to say (404), one with its reason (#9822).
 */
const REQUESTS = {
  ...NO_REQUESTS,
  latestSeq: 5,
  entries: [
    request(1, "192.168.1.31", "/", 2048),
    request(2, "192.168.1.31", "/termiHub-0.1.0.dmg", 48_000_000),
    request(3, "192.168.1.44", "/old.zip", 0, "404"),
    request(4, "192.168.1.44", "/", 2048),
    { ...request(5, "192.168.1.60", "/", 0, "throttled"), detail: "too many failed logins" },
  ],
  stats: {
    ...NO_REQUESTS.stats,
    activeConnections: 1,
    totalConnections: 5,
    bytesSent: 61_000_000,
    totalRequests: 5,
    errors: 2,
    topPaths: [
      { key: "/", count: 3 },
      { key: "/termiHub-0.1.0.dmg", count: 1 },
    ],
    topClients: [
      { key: "192.168.1.31", count: 2 },
      { key: "192.168.1.44", count: 2 },
      { key: "192.168.1.60", count: 1 },
    ],
    currentTransfers: [
      {
        id: 1,
        method: "GET",
        client: "192.168.1.44",
        path: "/termiHub-0.1.0.dmg",
        bytes: 13_000_000,
        startedAt: new Date(2026, 10, 26, 14, 25, 40).toISOString(),
      },
    ],
  },
};
const BOTH: { tunnels: Row[]; servers: Row[] } = {
  tunnels: [
    ...MIXED_TUNNELS.slice(0, 7),
    { id: "chain", name: "Shop database", status: "connected", over: { host: ON_LAB } },
    {
      id: "hop",
      name: "Shop database (hop on this computer)",
      status: "connected",
      over: { companionOf: "chain", ...onPort(15432) },
    },
  ],
  servers: [
    ...serversIn("running"),
    {
      id: "wide",
      name: "For the team",
      status: "running",
      over: { bindHost: "0.0.0.0", port: 8081 },
    },
    { id: "taken", name: "Docs", status: "error", error: WHY.port(8080), state: PORT },
  ],
};
const OFFLINE: { tunnels: Row[]; servers: Row[] } = {
  tunnels: [
    { id: "ok", name: "Grafana", status: "connected", over: onPort(13000) },
    ...tunnelsIn("notReachable", WHY.away, { host: ON_EDGE }, AGENT),
    {
      id: "late",
      name: "Metrics",
      status: "waiting",
      error: WHY.agent,
      over: { host: ON_EDGE },
      state: AGENT,
    },
  ],
  servers: [
    ...serversIn("notReachable", WHY.away, { host: ON_EDGE }, AGENT).slice(0, 1),
    { id: "own", name: "Release builds here", status: "running", over: { port: 8082 } },
  ],
};
/** Both kinds at once, per state. */
const BOTH_ROWS: Partial<Record<State, { tunnels: Row[]; servers: Row[] }>> = {
  "services--filled": BOTH,
  "services--agent-offline": OFFLINE,
  "services--closed": BOTH,
  "services--new-menu": BOTH,
  "services--new-tunnel": BOTH,
  "services--search": BOTH,
  "services--search-word": BOTH,
  "services--only-errors": BOTH,
  "services--stop-all": BOTH,
  "services--quit": BOTH,
  "services--open-connections": BOTH,
  "services--open-connections-why": {
    tunnels: WHY_ROWS,
    servers: [
      {
        id: "scans",
        name: "Scanner inbox",
        type: "ftp",
        status: "notReachable",
        error: WHY.away,
        over: { host: ON_EDGE },
        state: AGENT,
      },
    ],
  },
  "services--nothing": BOTH,
  "services--palette": BOTH,
  "services--narrow": BOTH,
  // #9278: each group's folders, in the user's order.
  "services--folders": {
    tunnels: BOTH.tunnels.map((row, index) =>
      index < 3 || index === 5
        ? { ...row, over: { ...row.over, folderId: index === 5 ? "old" : "staging" } }
        : row.id === "chain"
          ? { ...row, over: { ...row.over, folderId: "shop" } }
          : row
    ),
    servers: BOTH.servers.map((row) =>
      row.id === "wide" ? { ...row, over: { ...row.over, folderId: "team" } } : row
    ),
  },
  // #8198: one row of each of the six kinds, at rest.
  "services--kinds": { tunnels: tunnelsIn("disconnected"), servers: serversIn("stopped") },
};

/** The folders of a state's groups (#9278), as the regions publish them. */
const FOLDERS: Partial<Record<State, { tunnels: Fields[]; servers: Fields[] }>> = {
  "services--folders": {
    tunnels: [
      { id: "staging", name: "Staging", parentId: null, isExpanded: true },
      { id: "shop", name: "Shop", parentId: null, isExpanded: true },
      { id: "old", name: "Old", parentId: null, isExpanded: false },
    ],
    servers: [
      { id: "team", name: "Team shares", parentId: null, isExpanded: true },
      { id: "spare", name: "Spare", parentId: null, isExpanded: true },
    ],
  },
};

/** A state's service data, with its folders in the user's order (#9278). */
function withFolders(
  state: State,
  serviceData: NonNullable<VisualScenario["serviceData"]>
): NonNullable<VisualScenario["serviceData"]> {
  const folders = FOLDERS[state];
  if (!folders) return serviceData;
  const { tunnels, services } = serviceData as { tunnels: Fields; services: Fields };
  return {
    tunnels: { ...tunnels, folders: folders.tunnels, userOrder: true },
    services: { ...services, folders: folders.servers, userOrder: true },
  };
}

/** The service whose Activity a state shows, the first row (#6028, slice 9). */
const ACTIVITY_ROWS: Partial<Record<State, { tunnels: Row[]; servers: Row[] }>> = {
  "activity--tunnel": { tunnels: tunnelsIn("connected").slice(0, 1), servers: [] },
  "activity--tunnel-reconnecting": {
    tunnels: tunnelsIn("reconnecting", WHY.reconnecting).slice(0, 1),
    servers: [],
  },
  "activity--tunnel-error": {
    tunnels: tunnelsIn("error", WHY.ssh, undefined, SSH).slice(0, 1),
    servers: [],
  },
  "activity--tunnel-stopped": { tunnels: tunnelsIn("disconnected").slice(0, 1), servers: [] },
  // The counters say what the request log says (#6117).
  "activity--server": {
    tunnels: [],
    servers: serversIn(
      "running",
      undefined,
      { bindHost: "0.0.0.0" },
      {
        stats: {
          bytesSent: 61_000_000,
          bytesReceived: 0,
          activeConnections: 1,
          totalConnections: 5,
        },
      }
    ).slice(0, 1),
  },
  "activity--server-nobody": {
    tunnels: [],
    servers: serversIn("running", undefined, undefined, {
      stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
    }).slice(0, 1),
  },
  "activity--server-unavailable": { tunnels: [], servers: serversIn("running").slice(0, 1) },
  "activity--log-full": { tunnels: tunnelsIn("connected").slice(0, 1), servers: [] },
  "activity--path": {
    tunnels: [WHY_ROWS[1], ...tunnelsIn("connected").slice(1, 2)],
    servers: [],
  },
  "activity--target-refused": { tunnels: [WHY_ROWS[4]], servers: [] },
  "activity--old-agent": {
    tunnels: [],
    servers: serversIn("running", undefined, {
      host: { kind: "agent", agentId: "agent-lab" },
    }).slice(0, 1),
  },
};
const ACTIVITY_STATES = Object.keys(ACTIVITY_ROWS) as State[];

/** The tunnels of an SSH connection in its editor (#6028, slice 13). */
const CONNECTION_ROWS: Partial<Record<State, Row[]>> = {
  "connection--tunnels": [
    ...tunnelsIn("connected").slice(0, 1),
    ...tunnelsIn("disconnected").slice(2),
    WHY_ROWS[1],
  ],
  "connection--tunnels-empty": [],
};

/** At 14:20 today, plus `seconds`. */
const at = (seconds: number) => new Date(2026, 10, 26, 14, 20, seconds).getTime();
const event = (seconds: number, status: string, reason?: string) => ({
  atMs: at(seconds),
  status,
  ...(reason ? { reason } : {}),
});
const RAN = [event(0, "connecting"), event(2, "connected")];
const DROPS = [
  ...RAN,
  event(40, "reconnecting", "Connection lost. Try 1 of 10 at 14:20:41."),
  event(41, "reconnecting", "Connection lost. Try 2 of 10 at 14:20:43."),
  event(43, "reconnecting", WHY.reconnecting),
];
/** What happened before each state, as the backend keeps it. */
const EVENTS: Partial<Record<State, unknown[]>> = {
  "activity--tunnel": RAN,
  "activity--tunnel-reconnecting": DROPS,
  "activity--tunnel-error": [event(0, "connecting"), event(15, "error", WHY.ssh)],
  "activity--tunnel-stopped": [...RAN, event(50, "disconnected")],
  "activity--server": [event(0, "starting"), event(1, "running")],
  "activity--server-nobody": [event(0, "starting"), event(1, "running")],
  "activity--server-unavailable": [event(0, "starting"), event(1, "running")],
  // The ring keeps 200: a tunnel on a flaky line.
  "activity--log-full": Array.from({ length: 200 }, (_, i) =>
    event(i, i % 2 ? "connected" : "reconnecting", i % 2 ? undefined : WHY.reconnecting)
  ),
  "activity--old-agent": [event(0, "starting"), event(1, "running")],
  "activity--path": [
    event(0, "connecting"),
    event(15, "error", "Build Box did not answer in time."),
  ],
  "activity--target-refused": RAN,
};

const EDITOR_STATES = (Object.keys(STATES) as State[]).filter((state) =>
  state.startsWith("server-editor--")
);
const TUNNEL_EDITOR_STATES = (Object.keys(STATES) as State[]).filter((state) =>
  state.startsWith("tunnel-editor--")
);

/** What else the backend answers in a state. */
const ANSWERS: Partial<Record<State, Partial<VisualScenario>>> = {
  "servers--open-unknown": { networkInterfaces: [] },
  "server-editor--agent-addresses": { agentAddresses: true },
  "activity--server": { serverActivity: REQUESTS },
  "activity--server-nobody": { serverActivity: NO_REQUESTS },
  "activity--old-agent": { oldAgent: true },
  // Build Box is an SSH connection: its editor says so (#6117: no empty Type).
  "connection--tunnels": { sshType: true },
  "connection--tunnels-empty": { sshType: true },
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

interface GalleryState {
  sidebarView: string;
  setSidebarView(view: string): void;
  setSidebarWidth(width: number): void;
}

/** Linux, where a port below 1024 needs administrator rights (#10149). */
const LINUX_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

async function boot(page: Page, theme: string, state: State): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  if (state.endsWith("--privileged")) {
    await page.addInitScript((ua) => {
      Object.defineProperty(navigator, "userAgent", { get: () => ua });
    }, LINUX_UA);
  }
  await page.addInitScript(
    (scenario) => {
      window.__VISUAL_SCENARIO__ = scenario;
    },
    {
      populated: true,
      serviceData: withFolders(
        state,
        data(
          ACTIVITY_ROWS[state]?.tunnels ??
            CONNECTION_ROWS[state] ??
            BOTH_ROWS[state]?.tunnels ??
            TUNNEL_ROWS[state] ??
            (state.startsWith("tunnel-editor--") ? tunnelsIn("connected") : []),
          ACTIVITY_ROWS[state]?.servers ??
            BOTH_ROWS[state]?.servers ??
            SERVER_ROWS[state] ??
            // #10152: "Release builds" is set to 8080, the port the tunnel takes.
            (state.startsWith("server-editor--") || state.startsWith("tunnel-editor--port-taken")
              ? serversIn("running")
              : [])
        )
      ),
      serviceEvents: Object.fromEntries(
        ["db", "web", "silent", "refusing"].map((key) => [key, EVENTS[state] ?? []])
      ),
      ...ANSWERS[state],
    } satisfies VisualScenario
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => {
    const store = window.__visual.store.getState() as unknown as GalleryState;
    if (store.sidebarView !== "services") store.setSidebarView("services");
    window.__visual.applyTheme(t);
  }, theme);
  await page.locator(id("services-sidebar")).waitFor();
  await settle(page);
}

/**
 * What is wrong with a service row of Open connections (#6775): a name squeezed
 * by its detail, a raw bind, a red Stop.
 */
function openConnectionsProblems(): string[] {
  const problems: string[] = [];
  const section = document.querySelector('[data-testid="open-connections-services-section"]');
  const rows = Array.from(section?.querySelectorAll<HTMLElement>(".oc-row") ?? []);
  if (rows.length === 0) problems.push("no service rows");
  for (const row of rows) {
    const name = row.querySelector<HTMLElement>(".oc-row__name");
    const text = name?.textContent?.trim() ?? "";
    if (!name || !text) {
      problems.push(`a row without a name: ${row.textContent}`);
      continue;
    }
    // At least about 12 characters of it, or all of it when it is shorter.
    const ch = parseFloat(getComputedStyle(name).fontSize) * 0.5;
    const shown = name.getBoundingClientRect().width;
    if (shown + 1 < Math.min(name.scrollWidth, 12 * ch))
      problems.push(`${text}: the name shows ${Math.round(shown)}px`);
    if (row.textContent?.includes("0.0.0.0")) problems.push(`${text}: shows 0.0.0.0`);
    if (row.querySelector(".oc-row__kill.ui-btn--danger")) problems.push(`${text}: a red Stop`);
  }
  return problems;
}

/**
 * What is wrong with the columns of the service rows (#9040): the lead step,
 * Activity and the run control each start at one x on every row.
 */
function serviceColumnProblems(): string[] {
  const section = document.querySelector('[data-testid="open-connections-services-section"]');
  const rows = Array.from(section?.querySelectorAll<HTMLElement>(".oc-row--grid") ?? []);
  if (rows.length < 2) return [`${rows.length} grid rows`];
  const problems: string[] = [];
  for (const cell of [".oc-row__lead", ".oc-row__activity", ".oc-row__run"]) {
    const xs = rows.map((row) =>
      Math.round(row.querySelector<HTMLElement>(cell)?.getBoundingClientRect().left ?? -1)
    );
    if (new Set(xs).size !== 1) problems.push(`${cell} starts at ${xs.join(", ")}`);
  }
  // Every button of a column starts where the column starts.
  for (const row of rows) {
    for (const cell of [".oc-row__lead", ".oc-row__activity", ".oc-row__run"]) {
      const box = row.querySelector<HTMLElement>(cell)?.getBoundingClientRect();
      const button = row.querySelector<HTMLElement>(`${cell} .ui-btn`)?.getBoundingClientRect();
      if (box && button && Math.abs(button.left - box.left) > 1)
        problems.push(`${row.dataset.testid}: ${cell} button off its column`);
    }
  }
  return problems;
}

/**
 * What is wrong with a row's reason (#9040): it is the line under the name,
 * not cut by its clamp, and inside the dialog's visible list.
 */
function reasonProblems(reason: Element): string[] {
  const el = reason as HTMLElement;
  const problems: string[] = [];
  const row = el.closest(".oc-row");
  const title = row?.querySelector(".oc-row__title")?.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  if (title && box.top > title.bottom + 2) problems.push("not the line under the name");
  if (el.scrollHeight > el.clientHeight + 1) problems.push("cut by its clamp");
  let scroller = el.parentElement;
  while (scroller && getComputedStyle(scroller).overflowY === "visible") {
    scroller = scroller.parentElement;
  }
  const view = scroller?.getBoundingClientRect();
  if (view && (box.bottom > view.bottom + 1 || box.top < view.top - 1))
    problems.push(`outside the list: ${Math.round(box.bottom)} > ${Math.round(view.bottom)}`);
  return problems;
}

/**
 * What is wrong with a service row (#8114): it is the shared tree row, so its
 * name and its one mark stay inside it, its accessible name says its state and
 * nothing on it scrolls sideways or shows 0.0.0.0 (its tooltip may name the bind).
 */
function rowProblems(): string[] {
  const problems: string[] = [];
  for (const row of Array.from(document.querySelectorAll<HTMLElement>(".service-row"))) {
    const item = row.querySelector<HTMLElement>("[role=treeitem]");
    const name = row.querySelector(".connection-tree__label")?.textContent ?? "?";
    if (!row.classList.contains("tree-list-row")) problems.push(`${name}: not the shared row`);
    const box = row.getBoundingClientRect();
    for (const part of [".connection-tree__label", ".tree-row-mark", ".connection-tree__more"]) {
      for (const el of Array.from(row.querySelectorAll<HTMLElement>(part))) {
        const own = el.getBoundingClientRect();
        if (own.width === 0) continue;
        if (own.right > box.right + 1 || own.left < box.left - 1 || own.bottom > box.bottom + 1)
          problems.push(`${name}: ${part} leaves the row`);
      }
    }
    const label = item?.getAttribute("aria-label") ?? "";
    if (!label.startsWith(`${name}, `)) problems.push(`${name}: its name says ${label}`);
    if (row.textContent?.includes("0.0.0.0")) problems.push(`${name}: shows 0.0.0.0`);
    if (row.scrollWidth > row.clientWidth + 1) problems.push(`${name}: scrolls sideways`);
  }
  return problems;
}

/**
 * #9313: a reason line follows its row's depth. Inside a folder, under a
 * chained hop or an offline agent it starts as far right of its row's indent
 * as a top-level row's line does, never left of the row's icon column.
 * Runs in the page.
 */
function reasonIndentProblems(): string[] {
  const out: string[] = [];
  const offsets: { name: string; offset: number }[] = [];
  for (const line of Array.from(document.querySelectorAll<HTMLElement>(".service-row__reason"))) {
    const item = line.previousElementSibling?.querySelector<HTMLElement>("[role=treeitem]");
    const name = item?.querySelector(".connection-tree__label")?.textContent ?? "?";
    if (!item) {
      out.push(`${name}: its reason line follows no row`);
      continue;
    }
    const start = (el: HTMLElement) =>
      el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft);
    offsets.push({ name, offset: Math.round(start(line) - start(item)) });
  }
  const top = offsets[0]?.offset;
  for (const { name, offset } of offsets)
    if (Math.abs(offset - top) > 1)
      out.push(`${name}: its reason line starts ${offset}px from its row's indent, not ${top}px`);
  return out;
}

/** The one word each row of these shows at rest (#8414). */
const ON_ITS_WAY_WORDS: Partial<Record<State, string>> = {
  "tunnels--starting": "Starting",
  "tunnels--reconnecting": "Reconnecting",
  "tunnels--reconnecting-last": "Reconnecting",
  // The stop waits for its agent: nothing happens until it is back.
  "tunnels--stopping": "Pending",
  "servers--starting": "Starting",
  "servers--stopping": "Pending",
};

/** The failed rows whose hover action is their fix, and that fix's step (#8415). */
const FIXED_ROWS: Partial<Record<State, Record<string, string>>> = {
  "tunnels--why": { db: "editConnection", key: "reviewKey", web: "edit" },
  // #10149: a free port for port 80, the Who choice for an address that is gone.
  "tunnels--bind": { web80: "usePort", gone: "chooseWho" },
  "servers--why": { web: "chooseFolder", boot: "chooseFolder", scans: "edit" },
  "servers--error": { web: "usePort" },
};

/**
 * The failed rows whose reason line shows under them at rest (#8787), and the
 * step it leads with: the fix; without one, Retry follows the other steps.
 */
const REASON_ROWS: Partial<Record<State, Record<string, string>>> = {
  "tunnels--why": { ...FIXED_ROWS["tunnels--why"], silent: "openTerminal" },
  "servers--why": FIXED_ROWS["servers--why"],
  "tunnels--bind": FIXED_ROWS["tunnels--bind"],
};

/** The running row that does not work, and draws the warning mark (#8414). */
const WARNED_ROWS: Partial<Record<State, string>> = {
  "tunnels--why": "refusing",
  "tunnels--chained": "parent",
};

/**
 * #9037: the running row that fails says why under it at rest too, on the same
 * reason line in the warning tone, led by the step that makes it work (none for a
 * chain parent: its hop's line, right under it, carries the fix). Never Retry.
 */
const FAILING_REASONS: Partial<Record<State, { text: RegExp; step?: string }>> = {
  "tunnels--why": { text: /refused the connection/, step: "edit" },
  "tunnels--chained": { text: /this computer/ },
};

/**
 * The service rows whose dot says more than "Running" (#8414). Runs in the page.
 * A dot is the one plain running mark; any other state draws a word or a glyph.
 */
function dotsThatSayMore(): string[] {
  const out: string[] = [];
  for (const mark of Array.from(document.querySelectorAll(".service-row .tree-row-mark"))) {
    if (!mark.querySelector(".status-dot")) continue;
    // The row button's state; a tooltip trigger has a data-state of its own.
    const row = mark.closest(".service-row")?.querySelector("[role=treeitem]");
    const said = mark.getAttribute("aria-label") ?? "";
    // #8791: a folder shared for now keeps its dot beside its "Temporary" word,
    // which says the rest at rest; its dot still only says "Running".
    const running = mark.classList.contains("tree-row-mark--word")
      ? said.split(" · ").includes("Running")
      : said === "Running";
    if (row?.getAttribute("data-state") !== "running" || !running)
      out.push(`${row?.getAttribute("aria-label") ?? "?"}: a dot says "${said}"`);
  }
  return out;
}

/**
 * #8501: a group line's counts show whole parts only. A part is in sight
 * entirely or not at all ("1 error", never "1 wai…"); the line's tooltip and the
 * chips above say the rest.
 */
function cutCountParts(): string[] {
  const out: string[] = [];
  for (const count of Array.from(document.querySelectorAll(".sidebar-group-count"))) {
    const clip = [count, count.closest(".sidebar-section-header__actions")]
      .filter((el): el is Element => el !== null)
      .map((el) => el.getBoundingClientRect());
    const left = Math.max(...clip.map((r) => r.left));
    const right = Math.min(...clip.map((r) => r.right));
    const top = Math.max(...clip.map((r) => r.top));
    const bottom = Math.min(...clip.map((r) => r.bottom));
    // A line wider than its room was cut at its end, inside a word.
    if (count.scrollWidth > count.clientWidth + 1)
      out.push(`"${(count.textContent ?? "").trim()}" is cut at its end`);
    for (const part of Array.from(count.querySelectorAll(".sidebar-group-count__part"))) {
      const r = part.getBoundingClientRect();
      const seen = r.right > left && r.left < right && r.bottom > top && r.top < bottom;
      const whole =
        r.left >= left - 0.5 &&
        r.right <= right + 0.5 &&
        r.top >= top - 0.5 &&
        r.bottom <= bottom + 0.5;
      if (seen && !whole) out.push(`"${(part.textContent ?? "").trim()}" is cut`);
      if (part.scrollWidth > part.clientWidth + 1)
        out.push(`"${(part.textContent ?? "").trim()}" overflows itself`);
    }
  }
  return out;
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: WINDOWS.flatMap((w) =>
          THEMES.map((theme) => `${name}--${w.width}x${w.height}--${theme}.png`)
        ),
      })),
      null,
      2
    )}\n`
  );
});

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of THEMES) {
    test.describe(`services at ${size}, ${theme}`, () => {
      test.use({ viewport });

      /** Shoot and check; `pointed`: the pointer reveals buttons over the name. */
      async function shot(page: Page, state: State, root: string, pointed = false): Promise<void> {
        await settle(page);
        const path = join(DIR, `${state}--${size}--${theme}.png`);
        await page.screenshot({ path });
        if (pointed) return;
        const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
        expect.soft(issues, state).toEqual([]);
        expect.soft(await page.evaluate(rowProblems), state).toEqual([]);
        // #8114: a service row at rest is a Connections row.
        expect.soft(await page.evaluate(busyRestRows, undefined), state).toEqual([]);
        // #6388: no gap after "…", no word cut in two.
        expect.soft(await page.evaluate(middleEllipsisProblems), state).toEqual([]);
        // #8501: the group counts drop whole parts, never cut one mid-word.
        expect.soft(await page.evaluate(cutCountParts), state).toEqual([]);
        // #9313: every reason line keeps its row's indent, at any depth.
        expect.soft(await page.evaluate(reasonIndentProblems), state).toEqual([]);
      }

      const rows = { ...TUNNEL_ROWS, ...SERVER_ROWS };
      for (const state of Object.keys(rows) as State[]) {
        const kind = state.startsWith("tunnels") ? "tunnel" : "server";
        test(state, async ({ page }) => {
          await boot(page, theme, state);
          await expect(page.locator(".service-row")).toHaveCount(rows[state]!.length);
          // #8143: no service is selected before the user picks one.
          expect.soft(await page.evaluate(selectedRestRows, undefined), state).toEqual([]);
          const first = rows[state]![0].id;
          if (state.endsWith("--narrow")) {
            const min = Number(
              await page.locator(id("sidebar-resize-handle")).getAttribute("aria-valuemin")
            );
            await page.evaluate((width) => {
              (window.__visual.store.getState() as unknown as GalleryState).setSidebarWidth(width);
            }, min);
          } else if (state.endsWith("--hover")) {
            await page.locator(id(`${kind}-item-${first}`)).hover();
            // #8416: a running row shows Copy address, then Stop, then "…".
            const order = [`${kind}-copy-address-${first}`, `${kind}-stop-${first}`];
            const lefts: number[] = [];
            for (const testId of [...order, `${kind}-more-${first}`]) {
              const box = await page.locator(id(testId)).boundingBox();
              expect(box, testId).not.toBeNull();
              lefts.push(box!.x);
            }
            expect(
              [...lefts].sort((a, b) => a - b),
              state
            ).toEqual(lefts);
            await expect(page.locator(id(order[0]))).toHaveAttribute("aria-label", "Copy address");
          } else if (state.endsWith("--menu")) {
            await page.locator(id(`${kind}-item-${first}`)).hover();
            await page.locator(id(`${kind}-more-${first}`)).click();
            await page.locator("[role=menu]").waitFor();
          }
          if (state.endsWith("--tooltip")) {
            // #8114, #8147: the shared row's tooltip is the styled one on its
            // name, as a connection's; its lines are the row's description.
            const row = page.locator(id(`${kind}-item-${first}`));
            await row.locator(".connection-tree__label-tip").hover();
            await expect(row).toHaveAttribute("aria-description", /\S/);
            await expect(page.locator("[role=tooltip]").first()).toBeVisible();
          } else if (state.endsWith("--stop")) {
            await page.locator(id(`${kind}-item-${first}`)).hover();
            await page.locator(id(`${kind}-stop-${first}`)).click();
            await page.locator("[role=alertdialog], [role=dialog]").waitFor();
          } else if (state.endsWith("--delete")) {
            await page.locator(id(`${kind}-item-${first}`)).focus();
            await page.keyboard.press("Delete");
            await page.locator("[role=alertdialog], [role=dialog]").waitFor();
          } else if (state.endsWith("--edit")) {
            await page.locator(id(`tunnel-item-${first}`)).focus();
            await page.keyboard.press("Enter");
            await page.locator(id("tunnel-editor")).waitFor();
          }
          if (state.endsWith("--mixed-error")) {
            await page.locator(id("service-count-error")).click();
            await expect(page.locator(".service-row")).toHaveCount(1);
          }
          if (state.endsWith("--restart-to-apply")) {
            // #6774: what runs, the marker, and its Restart step (its menu's, #8114).
            const row = page.locator(id(`${kind}-item-${first}`));
            await expect(row).toHaveAttribute(
              "aria-description",
              kind === "tunnel" ? /localhost:15432/ : /localhost:8080/
            );
            await expect(row).toHaveAttribute(
              "aria-description",
              /Restart to apply your changes\./
            );
            // #8228: at rest the changed row draws the amber warning mark, not the
            // green running dot, and its hover action is Restart.
            const mark = row.locator(".tree-row-mark");
            await expect(mark).toHaveClass(/tree-row-mark--warning/);
            await expect(mark.locator("[data-icon=warning]")).toBeVisible();
            await expect(mark.locator(".status-dot")).toHaveCount(0);
            await expect(mark).toHaveAttribute("aria-label", /^Restart to apply your changes\./);
            // The plain running row beside it keeps its dot.
            const plain = page.locator(".service-row").nth(1).locator(".tree-row-mark");
            await expect(plain.locator(".status-dot")).toHaveCount(1);
            await row.hover();
            const restart = page.locator(
              id(kind === "tunnel" ? `tunnel-reconnect-${first}` : `server-restart-${first}`)
            );
            await expect(restart).toBeVisible();
            await expect(restart).toHaveAttribute("aria-label", "Restart");
            // Restart is the counter-clockwise arrow, never Retry's refresh glyph.
            await expect(restart.locator("svg.lucide-rotate-ccw")).toHaveCount(1);
            await expect(page.locator(id(`${kind}-stop-${first}`))).toHaveCount(0);
            await parkPointer(page);
          }
          if (state === "tunnels--why") {
            // #7874, #8114: the step most likely to clear the error is the first
            // entry of the row's menu: its fix, else Retry on the row.
            for (const [row, step] of [
              ["db", "tunnel-edit-connection-db"],
              ["key", "tunnel-review-key-key"],
              ["web", "tunnel-edit-port-web"],
            ]) {
              await page.locator(id(`tunnel-item-${row}`)).hover();
              await page.locator(id(`tunnel-more-${row}`)).click();
              await expect(page.locator("[role=menuitem]").first()).toHaveAttribute(
                "data-testid",
                step
              );
              await page.keyboard.press("Escape");
            }
            await expect(page.locator(id("tunnel-retry-silent"))).toHaveCount(1);
            // Retry draws the one Retry glyph, the refresh glyph.
            await expect(
              page.locator(`${id("tunnel-retry-silent")} svg.lucide-refresh-cw`)
            ).toHaveCount(1);
            await parkPointer(page);
          }
          // #8206: a failure (crossed octagon) and a warning (triangle) differ by
          // glyph, never by colour alone.
          const sidebar = page.locator(id("services-sidebar"));
          await expect(
            sidebar.locator(".tree-row-mark--error svg:not([data-icon=failure])")
          ).toHaveCount(0);
          await expect(
            sidebar.locator(".tree-row-mark--warning svg:not([data-icon=warning])")
          ).toHaveCount(0);
          if (/--error$/.test(state)) {
            await expect(
              sidebar.locator(".tree-row-mark--error [data-icon=failure]").first()
            ).toBeVisible();
          }
          // #9038: nothing internal reaches a row, wherever the service runs.
          if (state === "servers--why") {
            await expect(sidebar).not.toContainText("Remote agent error");
          }
          // #10149: no OS words and no "forwarder" on a failed bind.
          if (state === "tunnels--bind") {
            await expect(sidebar).not.toContainText(/os error|forwarder/);
          }
          // #8414: what differs reads at rest, never by a dot's colour alone: a
          // dot is only ever the plain "Running" mark.
          expect.soft(await page.evaluate(dotsThatSayMore), state).toEqual([]);
          const word = ON_ITS_WAY_WORDS[state];
          if (word) {
            const marks = sidebar.locator(".service-row .tree-row-mark");
            await expect(marks).toHaveCount(rows[state]!.length);
            for (const text of await marks.allTextContents()) expect.soft(text, state).toBe(word);
          }
          // #8791: a folder shared for now says so at rest; a permanent one does not.
          if (state === "servers--shared") {
            const mark = page.locator(id("server-temporary-shared"));
            await expect(mark).toHaveText("Temporary");
            await expect(mark).toHaveAttribute("aria-label", /Removed when termiHub closes/);
            await expect(page.locator("[data-testid^=server-temporary-]")).toHaveCount(1);
          }
          if (state === "tunnels--starts-by-itself") {
            for (const row of rows[state]!) {
              await expect(page.locator(id(`tunnel-starts-by-${row.id}`))).toHaveText("Auto");
            }
          }
          // #8415: a failed row whose reason has a fix offers that fix as its hover
          // action (and Space), not Retry.
          for (const [row, step] of Object.entries(FIXED_ROWS[state] ?? {})) {
            const fix = page.locator(id(`${kind}-fix-${row}`));
            await expect(fix, row).toHaveAttribute("data-step", step);
            await expect(page.locator(id(`${kind}-retry-${row}`)), row).toHaveCount(0);
          }
          // #8787: a failed row says why under it, at rest, with its fix first:
          // the shared reason line (#6160, #8333), readable without hovering.
          for (const [row, step] of Object.entries(REASON_ROWS[state] ?? {})) {
            const line = page.locator(id(`${kind}-reason-line-${row}`));
            const error = rows[state]!.find((r) => r.id === row)?.error ?? "";
            await expect(line, row).toBeVisible();
            await expect(line, row).toHaveAttribute("data-state", "error");
            await expect(line, row).toContainText(error.split(":").pop()!.trim().slice(0, 24));
            const first = line.locator("button").first();
            await expect(first, row).toBeVisible();
            await expect(first, row).toHaveAttribute(
              "data-testid",
              `${kind}-reason-step-${step}-${row}`
            );
            const fixed = FIXED_ROWS[state]?.[row] !== undefined;
            await expect(page.locator(id(`${kind}-reason-step-retry-${row}`)), row).toHaveCount(
              fixed ? 0 : 1
            );
          }
          const warned = WARNED_ROWS[state];
          if (warned) {
            const mark = page.locator(id(`tunnel-reason-${warned}`));
            await expect(mark).toHaveClass(/tree-row-mark--warning/);
            await expect(mark.locator("[data-icon=warning]")).toBeVisible();
            const failing = FAILING_REASONS[state]!;
            const line = page.locator(id(`tunnel-reason-line-${warned}`));
            await expect(line).toBeVisible();
            await expect(line).toHaveAttribute("data-state", "warning");
            await expect(line).toContainText(failing.text);
            if (failing.step) {
              await expect(line.locator("button").first()).toHaveAttribute(
                "data-testid",
                `tunnel-reason-step-${failing.step}-${warned}`
              );
            }
            await expect(page.locator(id(`tunnel-reason-step-retry-${warned}`))).toHaveCount(0);
            // #8499: the list counts it as failing, with the same triangle, not as running.
            await expect(
              sidebar
                .locator(
                  `${id("service-count-failing")}, .sidebar-group-count__problem--failing [data-icon=warning]`
                )
                .first()
            ).toBeVisible();
          }
          if (state === "servers--open") {
            await expect(
              sidebar.locator(".tree-row-mark--warning [data-icon=warning]").first()
            ).toBeVisible();
          }
          const over = /--(hover|menu|tooltip|stop|delete)$/.test(state);
          await shot(page, state, id("services-sidebar"), over);
        });
      }

      for (const state of ACTIVITY_STATES) {
        test(state, async ({ page }) => {
          await boot(page, theme, state);
          const tunnel = ACTIVITY_ROWS[state]!.tunnels.length > 0;
          const first = (tunnel ? ACTIVITY_ROWS[state]!.tunnels : ACTIVITY_ROWS[state]!.servers)[0];
          const kind = tunnel ? "tunnel" : "server";
          // #8114: Activity is an entry of the row's menu.
          await page.locator(id(`${kind}-item-${first.id}`)).hover();
          await page.locator(id(`${kind}-more-${first.id}`)).click();
          await page.locator(id(`${kind}-more-activity-${first.id}`)).click();
          await page.locator(id("service-activity")).waitFor();
          if (!tunnel) await page.locator(id(`server-activity-${first.id}`)).waitFor();
          await parkPointer(page);
          await page.evaluate(() => (document.activeElement as HTMLElement).blur());
          if (state === "activity--server") {
            // #9822: a failed request says why in its row, and differs by its glyph.
            await expect(page.locator(id("server-activity-detail-5"))).toHaveText(
              "too many failed logins"
            );
            await expect(
              page.locator(id("server-activity-row-3")).locator("[data-icon=failure]")
            ).toBeVisible();
          }
          if (state === "activity--target-refused") {
            // #8499: it runs but fails: its row's warning triangle, never the green dot.
            const line = page.locator(".service-activity__state");
            await expect(line.locator(".status-dot")).toHaveCount(0);
            await expect(line.locator("[data-icon=warning]")).toBeVisible();
            await expect(page.locator(id("service-activity-state"))).toHaveText("Failing");
            // Its fix is the button, Stop the quiet one.
            await expect(page.locator(id("service-activity-next-edit"))).toHaveClass(
              /ui-btn--secondary/
            );
          }
          if (
            state === "activity--tunnel-error" ||
            state === "activity--path" ||
            state === "activity--tunnel-stopped"
          ) {
            // #8788: a failure differs by glyph: no colour-only red dot remains.
            const activity = page.locator(id("service-activity"));
            await expect(activity.locator(".status-dot--error")).toHaveCount(0);
            if (state !== "activity--tunnel-stopped") {
              await expect(
                page.locator(id("service-activity-failed")).locator("[data-icon=failure]")
              ).toBeVisible();
              await expect(
                page.locator(id("service-activity-event-0")).locator("[data-icon=failure]")
              ).toBeVisible();
            }
          }
          if (state === "activity--tunnel-error") {
            // #10151: "What happened" has the request log's Copy, in its heading's row.
            const copy = page.locator(id("service-activity-events-copy"));
            await expect(copy).toHaveText("Copy");
            await expect(copy).toHaveClass(/ui-btn--ghost/);
            const row = page.locator(".service-activity__heading-row");
            await expect(row.locator(id("service-activity-events-copy"))).toBeVisible();
          }
          if (state === "activity--server") {
            // #10151: both logs' Copy is the one button.
            const events = page.locator(id("service-activity-events-copy"));
            const requests = page.locator(id(`server-activity-copy-${first.id}`));
            await expect(events).toHaveClass((await requests.getAttribute("class")) ?? "");
          }
          if (state === "activity--path") {
            // #8788: the reason on its own line, the step below it as a button with its icon.
            await expect(page.locator(id("service-activity-reason")).locator("button")).toHaveCount(
              0
            );
            const step = page
              .locator(id("service-activity-steps"))
              .locator(id("service-activity-next-openTerminal"));
            await expect(step.locator("svg")).toBeVisible();
          }
          await shot(page, state, id(tunnel ? "tunnel-editor" : "server-editor"));
        });
      }

      for (const state of Object.keys(CONNECTION_ROWS) as State[]) {
        test(state, async ({ page }) => {
          await boot(page, theme, state);
          // The editor before saving needs the connection types, which this harness
          // does not serve: that state is a component test (#6028, slice 13).
          await page.evaluate(() => {
            void window.__visual.store.getState().openConnectionEditorTab("Work/Build Box");
          });
          const section = page.locator(id("connection-port-forwarding-section"));
          await section.scrollIntoViewIfNeeded();
          await parkPointer(page);
          await shot(page, state, id("connection-port-forwarding-section"));
        });
      }

      for (const state of TUNNEL_EDITOR_STATES) {
        test(state, async ({ page }) => {
          await boot(page, theme, state);
          const field = (name: string) => page.locator(id(`tunnel-editor-${name}`));
          const open = async (kind: string) => {
            await page.locator(id("service-new-btn")).click();
            await page.locator(id(`service-new-tunnel-${kind}`)).click();
            await page.locator(id("tunnel-editor")).waitFor();
          };
          const onAgent = async () => {
            await field("host").click();
            await page.locator("[role=option]").nth(1).click();
          };
          switch (state) {
            case "tunnel-editor--local":
              await open("local");
              await field("remote-host").fill("db.internal");
              await field("remote-port").fill("5432");
              break;
            case "tunnel-editor--remote":
            case "tunnel-editor--dynamic":
              await open(state.slice("tunnel-editor--".length));
              break;
            case "tunnel-editor--open":
              await open("local");
              await field("bind-network").click();
              break;
            case "tunnel-editor--open-remote":
              await open("remote");
              await field("bind-network").click();
              break;
            case "tunnel-editor--missing":
              await open("local");
              await field("remote-host").fill("");
              await field("save-start").click({ force: true });
              // #9713: one full-width row above the actions, with the info icon.
              await expectStatusRow(page, id("tunnel-editor-actions"), id("tunnel-editor-note"));
              await expect(
                page.locator(id("tunnel-editor-still-needed")).locator(".ui-inline-status__icon")
              ).toBeVisible();
              break;
            case "tunnel-editor--agent":
              await open("local");
              await onAgent();
              await field("reachability").scrollIntoViewIfNeeded();
              break;
            case "tunnel-editor--kinds":
              await open("local");
              await page.locator(id("tunnel-editor-change-type")).click();
              break;
            case "tunnel-editor--path":
              await open("local");
              await field("show-path").click();
              await field("endpoints").scrollIntoViewIfNeeded();
              break;
            case "tunnel-editor--privileged":
              await open("local");
              await field("local-port").fill("80");
              await field("remote-host").fill("shop.internal");
              await field("remote-port").fill("80");
              await expect(field("port-privileged")).toBeVisible();
              // A warning, never a refusal (#10149).
              await expect(field("save")).not.toHaveAttribute("aria-disabled", "true");
              break;
            case "tunnel-editor--port-taken":
            case "tunnel-editor--port-taken-dynamic": {
              // #10152: the note beside the port, its Use link and the footer's part.
              await open(state === "tunnel-editor--port-taken" ? "local" : "dynamic");
              await field("local-port").fill("8080");
              if (state === "tunnel-editor--port-taken") {
                await field("remote-host").fill("db.internal");
                await field("remote-port").fill("5432");
              }
              await expect(field("port-taken")).toContainText("Release builds");
              await expect(field("use-port")).toHaveText("Use 8081");
              const note = page.locator(id("tunnel-editor-note"));
              await expect(note).toContainText("Port 8080 is taken");
              // All three at 800x600 too, without scrolling.
              for (const part of [field("port-taken"), field("use-port"), note]) {
                await expect(part).toBeInViewport({ ratio: 1 });
              }
              await parkPointer(page);
              break;
            }
            case "tunnel-editor--edit":
              await page.locator(id("tunnel-item-db")).focus();
              await page.keyboard.press("Enter");
              await page.locator(id("tunnel-editor")).waitFor();
              break;
          }
          await shot(page, state, id("tunnel-editor"));
        });
      }

      for (const state of EDITOR_STATES) {
        test(state, async ({ page }) => {
          await boot(page, theme, state);
          const field = (name: string) => page.locator(id(`server-dialog-${name}`));
          const open = async (kind: string) => {
            await page.locator(id("service-new-btn")).click();
            await page.locator(id(`service-new-server-${kind}`)).click();
            await page.locator(id("server-editor")).waitFor();
          };
          /** Where the reviewer should look, as the user scrolled there. */
          const look = (name: string) => field(name).scrollIntoViewIfNeeded();
          switch (state) {
            case "server-editor--http":
            case "server-editor--ftp":
            case "server-editor--tftp":
              await open(state.slice("server-editor--".length));
              // #8790: its start options under the tunnel editor's "Start" group.
              await expect(field("start").locator(".service-editor__label")).toHaveText("Start");
              break;
            case "server-editor--port-taken":
              await open("http");
              await field("port").fill("8080");
              // #9713: "Still needed … · Port 8080 is taken" on its own row.
              await expectStatusRow(page, id("server-editor-actions"), id("server-editor-note"));
              break;
            case "server-editor--privileged":
              await open("http");
              await field("root").fill("/srv/shop");
              await field("port").fill("80");
              await expect(field("port-privileged")).toBeVisible();
              await expect(field("save")).not.toHaveAttribute("aria-disabled", "true");
              break;
            case "server-editor--share":
              await page.evaluate(() => {
                const store = window.__visual.store.getState() as unknown as {
                  openServerEditorTab(id: null, options: object): void;
                };
                store.openServerEditorTab(null, { serverType: "http", folder: "/home/ann/Builds" });
              });
              await page.locator(id("server-editor")).waitFor();
              break;
            case "server-editor--missing":
              await open("tftp");
              await field("save-start").click({ force: true });
              await expectStatusRow(page, id("server-editor-actions"), id("server-editor-note"));
              await expect(
                page.locator(id("server-editor-still-needed")).locator(".ui-inline-status__icon")
              ).toBeVisible();
              break;
            case "server-editor--warning":
              await open("ftp");
              await field("root").fill("/srv/inbox");
              await field("bind-network").click();
              await field("can-upload").click();
              await look("warning");
              break;
            case "server-editor--sign-in":
              await open("http");
              await field("root").fill("/srv/docs");
              await field("bind-network").click();
              await field("signin").click();
              await field("username").fill("team");
              await look("password");
              break;
            case "server-editor--address":
              await open("http");
              await field("root").fill("/srv/docs");
              await field("bind-address").click();
              await look("address");
              break;
            case "server-editor--agent-addresses":
            case "server-editor--agent-offline":
              await open("http");
              await field("runloc").click();
              await page
                .locator("[role=option]")
                .nth(state.endsWith("offline") ? 2 : 1)
                .click();
              await field("root").fill("/srv/docs");
              await field("bind-address").click();
              await look(state.endsWith("offline") ? "address-note" : "address");
              // #8790: an example, never a value that reads as typed.
              if (state.endsWith("offline")) {
                await expect(field("address")).toHaveAttribute("placeholder", "e.g. 10.0.0.5");
              }
              break;
            case "server-editor--agent":
              await open("http");
              await field("runloc").click();
              await page.locator("[role=option]").nth(1).click();
              await field("root").fill("/srv/docs");
              await field("bind-address").click();
              await field("address").fill("10.0.0.5");
              break;
            case "server-editor--kinds":
              await open("http");
              await page.locator(id("server-editor-change-type")).click();
              break;
            case "server-editor--edit":
            case "server-editor--unsaved":
              await page.locator(id("server-item-web")).focus();
              await page.keyboard.press("Enter");
              await page.locator(id("server-editor")).waitFor();
              if (state === "server-editor--unsaved") {
                // A change a user makes: a clearer name (#6117: not "Release builds 2").
                await field("name").fill("Release builds for testers");
                await field("cancel").click();
                await page.locator("[role=alertdialog], [role=dialog]").waitFor();
              }
              break;
          }
          await shot(
            page,
            state,
            state === "server-editor--unsaved" ? "[role=dialog]" : id("server-editor"),
            state === "server-editor--unsaved"
          );
        });
      }

      for (const state of Object.keys(BOTH_ROWS) as State[]) {
        test(state, async ({ page }) => {
          await boot(page, theme, state);
          const sidebar = id("services-sidebar");
          let over = false;
          switch (state) {
            case "services--agent-offline": {
              // The shared tree row (#8147): its name and the one "Offline"
              // mark; the count and what its services do are its tooltip.
              // It stands inside each group it has services in, after the
              // group's own services, and opens and closes (#9279).
              const line = page.locator(id("service-agent-tunnel-agent-edge"));
              const mark = page.locator(id("service-agent-count-tunnel-agent-edge"));
              await expect(mark).toHaveText("Offline");
              await expect(mark).toHaveAttribute("aria-label", "Offline · 4 services");
              await expect(line).toHaveAttribute("aria-expanded", "true");
              await expect(line).toHaveAttribute(
                "aria-description",
                /Services on this agent may still be running; termiHub cannot check until it connects\./
              );
              await expect(
                page.locator(id("service-agent-count-fileServer-agent-edge"))
              ).toHaveAttribute("aria-label", "Offline · 1 service");
              const order = await page
                .locator(`${id("services-list")} [role=treeitem]`)
                .evaluateAll((items) => items.map((item) => item.getAttribute("data-testid")));
              expect(order.indexOf("service-group-tunnels")).toBeLessThan(
                order.indexOf("service-agent-tunnel-agent-edge")
              );
              expect(order.indexOf("service-agent-tunnel-agent-edge")).toBeLessThan(
                order.indexOf("service-group-file-servers")
              );
              // Every row under it says its state: an offline one "Offline".
              const offline = page.locator(
                `${id("services-list")} [data-testid^=tunnel-item-][aria-label$=", Offline"]`
              );
              await expect(offline).toHaveCount(3);
              await expect(offline.first().locator(".tree-row-mark")).toHaveText("Offline");
              await expect(page.locator(id("tunnel-status-late"))).toHaveAttribute(
                "aria-label",
                /^Waiting for agent · until 14:32/
              );
              break;
            }
            case "services--closed":
              await page.locator(id("service-group-tunnels")).click();
              await expect(page.locator("[data-testid^=tunnel-item-]")).toHaveCount(0);
              break;
            case "services--new-menu":
              await page.locator(id("service-new-btn")).click();
              await page.locator("[role=menu]").waitFor();
              over = true;
              break;
            case "services--new-tunnel":
              await page.locator(id("service-new-btn")).click();
              await page.locator(id("service-new-tunnel-remote")).click();
              await expect(page.locator(id("tunnel-editor-title"))).toContainText("Let a server");
              break;
            case "services--search":
              await page.locator(id("services-search")).fill("15003");
              await expect(page.locator(".service-row")).toHaveCount(1);
              // #8570: why it matched, under its name, with the match marked.
              await expect(page.locator(".service-row [data-testid^=search-hit-] mark")).toHaveText(
                "15003"
              );
              break;
            case "services--search-word":
              await page.locator(id("services-search")).fill("file server");
              await expect(page.locator("[data-testid^=tunnel-item-]")).toHaveCount(0);
              break;
            case "services--only-errors":
              await page.locator(id("service-count-error")).click();
              await page.locator(id("services-show-all")).waitFor();
              await parkPointer(page);
              break;
            case "services--stop-all":
              // In the toolbar's "…" while the sidebar is narrow.
              if (!(await page.locator(id("services-stop-all")).isVisible())) {
                await page.locator(id("services-more")).click();
              }
              await page.locator(id("services-stop-all")).click();
              await page.locator(id("confirm-service-lifecycle-dialog")).waitFor();
              {
                // #9040: who it cuts off, each in the Quit dialog's row (its kind's
                // glyph, name, where and who), never a plain bullet.
                const dialog = page.locator(id("confirm-service-lifecycle-dialog"));
                await expect.soft(dialog.locator("li"), state).toHaveCount(0);
                const rows = dialog.locator('[data-testid^="confirm-service-lifecycle-service-"]');
                expect.soft(await rows.count(), state).toBeGreaterThan(0);
                const glyphs = await rows
                  .locator(".oc-row__icon svg")
                  .evaluateAll((svgs) => svgs.map((svg) => svg.getAttribute("data-icon")));
                expect.soft(glyphs.length, state).toBe(await rows.count());
                expect
                  .soft(
                    glyphs.filter((glyph) => !glyph || glyph === "service"),
                    state
                  )
                  .toEqual([]);
              }
              over = true;
              break;
            case "services--open-connections":
            case "services--open-connections-why": {
              if (!(await page.locator(id("services-open-connections")).isVisible())) {
                await page.locator(id("services-more")).click();
              }
              await page.locator(id("services-open-connections")).click();
              await page.locator(id("open-connections-services-section")).waitFor();
              await settle(page);
              expect.soft(await page.evaluate(openConnectionsProblems), state).toEqual([]);
              // #7874: every service row has one bordered button, the fix before Retry.
              const services = page.locator(id("open-connections-services-section"));
              const serviceRows = services.locator(".oc-row", {
                has: page.locator(".oc-row__remedies"),
              });
              for (const row of await serviceRows.all()) {
                expect.soft(await row.locator(".ui-btn--secondary").count(), state).toBe(1);
              }
              // #9040: each kind of button has its column, the same x on every row.
              expect.soft(await page.evaluate(serviceColumnProblems), state).toEqual([]);
              if (state === "services--open-connections-why") {
                // #8499: one that runs but fails has the amber chip and the triangle,
                // never a green "Running", and comes after the problems.
                const refusing = page.locator(id("open-connections-tunnel-refusing"));
                const chip = refusing.locator(".oc-row__state");
                await expect(chip).toHaveAttribute("data-state", "failing");
                await expect(chip).toHaveText("Failing");
                await expect(chip.locator("[data-icon=warning]")).toBeVisible();
                await expect(
                  services.locator('.oc-row__state[data-state="connected"]')
                ).toHaveCount(0);
                // #9040: the offline row's fix is the bordered button, Stop when back quiet.
                const offline = page.locator(id("open-connections-embedded-server-scans"));
                await expect(offline.locator(".oc-row__lead .ui-btn--secondary")).toHaveText(
                  "Connect agent"
                );
                await expect(offline.locator(".oc-row__run .ui-btn--ghost")).toHaveText(
                  "Stop when back"
                );
                // #9040: the failing row's reason is its second line, all of it in view.
                const reason = refusing.locator('[data-testid="oc-row-reason"]');
                expect.soft(await reason.evaluate(reasonProblems), state).toEqual([]);
                // An error chip carries the crossed octagon of its row.
                await expect(
                  services
                    .locator('.oc-row__state[data-state="error"] [data-icon="failure"]')
                    .first()
                ).toBeVisible();
              }
              over = true;
              break;
            }
            case "services--quit":
              await page.evaluate(() => {
                const store = window.__visual.store.getState() as unknown as {
                  prepareAppQuit(owns: boolean): string;
                };
                store.prepareAppQuit(true);
              });
              await page.locator(id("close-window-decision-dialog")).waitFor();
              {
                // #8502: each service draws its Open connections row, with its
                // kind's glyph, never the generic service glyph, and no row
                // repeats the "Will be stopped" the header says once.
                const glyphs = await page
                  .locator('[data-testid^="close-window-decision-service-"] .oc-row__icon svg')
                  .evaluateAll((svgs) => svgs.map((svg) => svg.getAttribute("data-icon")));
                expect.soft(glyphs.length, state).toBeGreaterThan(0);
                expect
                  .soft(
                    glyphs.filter((glyph) => !glyph || glyph === "service"),
                    state
                  )
                  .toEqual([]);
                await expect
                  .soft(page.locator(id("close-window-decision-dialog")), state)
                  .not.toContainText("Will be stopped");
              }
              over = true;
              break;
            case "services--nothing":
              await page.locator(id("services-search")).fill("jenkisn");
              await page.locator(id("services-none")).waitFor();
              break;
            case "services--palette":
              await page.evaluate(() => {
                const store = window.__visual.store.getState() as unknown as {
                  setCommandPaletteOpen(open: boolean): void;
                };
                store.setCommandPaletteOpen(true);
              });
              await page.locator("[role=combobox]").fill("tunnel");
              await page.getByText("Show services").waitFor();
              {
                // #8419: a new tunnel draws its kind's glyph, not the command
                // chevron, and "Stop all services" follows the ways to make one.
                const rows = await page
                  .locator('[data-testid^="command-palette-item-"]')
                  .evaluateAll((items) =>
                    items.map((item) => ({
                      key: item.getAttribute("data-testid") ?? "",
                      chevron: !!item.querySelector("svg.lucide-chevrons-right"),
                    }))
                  );
                const fresh = rows.filter((row) => row.key.includes("command:new-service-"));
                expect(fresh.length).toBeGreaterThan(0);
                expect(fresh.filter((row) => row.chevron)).toEqual([]);
                const keys = rows.map((row) => row.key);
                const stopAll = keys.findIndex((key) => key.endsWith("command:stop-all-services"));
                const lastNew = keys.reduce(
                  (last, key, index) => (key.includes("command:new-service-") ? index : last),
                  -1
                );
                if (stopAll >= 0) expect(stopAll).toBeGreaterThan(lastNew);
                // #9041: the tunnels themselves come first, one row each, so a
                // big window shows most of them, not one tunnel's actions.
                const shown = await page
                  .locator('[data-testid^="command-palette-item-command:"]')
                  .evaluateAll((items) => {
                    const list = document.getElementById("command-palette-list");
                    const box = list?.getBoundingClientRect();
                    return items.flatMap((item) => {
                      const key = item.getAttribute("data-testid") ?? "";
                      const service = /-service-(.+)$/.exec(key);
                      const r = item.getBoundingClientRect();
                      const inView = !!box && r.top >= box.top && r.bottom <= box.bottom + 1;
                      return service && !key.includes("new-service-") && inView ? [service[1]] : [];
                    });
                  });
                expect(new Set(shown).size).toBe(shown.length);
                if (viewport.height >= 800) {
                  expect(new Set(shown).size).toBeGreaterThanOrEqual(5);
                }
              }
              over = true;
              break;
            case "services--kinds": {
              // #8198: each row draws its kind's glyph, the one its New ▾ entry
              // draws; no two kinds look alike and no row draws a folder.
              const drawn = await page
                .locator(".service-row svg[data-icon]")
                .evaluateAll((svgs) => svgs.map((svg) => svg.getAttribute("data-icon")));
              expect(drawn.sort()).toEqual(
                ["tunnel-local", "tunnel-remote", "tunnel-dynamic"]
                  .concat(["server-http", "server-ftp", "server-tftp"])
                  .sort()
              );
              await expect(page.locator(".service-row svg.lucide-folder-open")).toHaveCount(0);
              break;
            }
            case "services--folders": {
              // The one folder tree's rows (#9278): folders first in their
              // group, a closed one says how many it holds, an empty one how
              // to fill it, and a chained pair stays together in its folder.
              const order = await page
                .locator(`${id("services-list")} [role=treeitem]`)
                .evaluateAll((items) => items.map((item) => item.getAttribute("data-testid")));
              expect(order.slice(0, 4)).toEqual([
                "service-group-tunnels",
                "service-folder-toggle-staging",
                "tunnel-item-m0",
                "tunnel-item-m1",
              ]);
              expect(order.indexOf("tunnel-item-hop")).toBe(order.indexOf("tunnel-item-chain") + 1);
              expect(order.indexOf("service-folder-toggle-team")).toBe(
                order.indexOf("service-group-file-servers") + 1
              );
              await expect(page.locator(id("service-folder-toggle-old-count"))).toHaveText("1");
              await expect(page.locator(id("services-sidebar"))).toContainText(
                "Empty — drag file servers here."
              );
              // #9313: a failed row in a folder and one at the top level both
              // say why; the shot's check holds their lines to one indent.
              await expect(page.locator(id("tunnel-reason-line-m2"))).toBeVisible();
              await expect(page.locator(id("server-reason-line-taken"))).toBeVisible();
              break;
            }
            case "services--narrow": {
              const min = Number(
                await page.locator(id("sidebar-resize-handle")).getAttribute("aria-valuemin")
              );
              await page.evaluate((width) => {
                const store = window.__visual.store.getState() as unknown as GalleryState;
                store.setSidebarWidth(width);
              }, min);
              break;
            }
          }
          await shot(page, state, sidebar, over);
        });
      }

      test("services--empty", async ({ page }) => {
        await boot(page, theme, "services--empty");
        await page.locator(id("services-empty")).waitFor();
        await shot(page, "services--empty", id("services-sidebar"));
      });
    });
  }
}
