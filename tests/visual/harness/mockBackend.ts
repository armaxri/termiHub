/**
 * In-browser stand-in for the Rust backend used by the rendered visual checks
 * (#4712).
 *
 * The harness page installs this through `@tauri-apps/api/mocks` `mockIPC`, the
 * same Tauri-provided IPC mock the unit tests build on, so the real `app/src/main.tsx`
 * boots in plain headless Chromium with no Tauri shell. Responses are seeded from
 * the golden wire fixtures the Rust side serialises (`app/src/test/fixtures/wire/`),
 * so the sidebars render real-shaped rows rather than hand-typed guesses.
 *
 * A scenario (set by the Playwright spec before the page loads, through
 * `window.__VISUAL_SCENARIO__`) switches the few responses a surface depends on,
 * e.g. a locked master-password store for the unlock dialog.
 */

import connectionsWire from "../../../app/src/test/fixtures/wire/connections.json";
import {
  foldBroadcast,
  isBroadcastRegion,
  pushBroadcast,
  subscribeBroadcast,
} from "./broadcastRegion";
import type { ConnectionFolder } from "../../../app/src/types/connection";
import type { WindowInfo } from "../../../app/src/types/window";
import type { OsAuthInfo } from "../../../app/src/types/credential";
import type { UnlockCredentialStoreError } from "../../../app/src/types/generated/UnlockCredentialStoreError";
import { t } from "../../../app/src/i18n/catalog";
import { placeFolder } from "../../../app/src/utils/folderMove";
import {
  PLUGIN_JS_PACKAGE,
  PLUGIN_JS_PREVIEW,
  PLUGIN_JS_TRUST,
  PLUGIN_UPDATE_PACKAGE,
  PLUGIN_UPDATE_PREVIEW,
  PLUGIN_UPDATE_TRUST,
} from "./pluginUpdatePreview";
import { CHOICE_HELP_CONNECTIONS } from "./choiceHelpIds";
import { STORED_SECRET_CONNECTIONS } from "./storedSecretIds";
import {
  BUSY_HOST,
  BUSY_SESSION_ID,
  MONITOR_KEY,
  MONITOR_SESSION_ID,
  VISUAL_SESSION_ID,
} from "./interactionIds";
import { MOBAXTERM_CANDIDATES, MOBAXTERM_PREVIEW } from "./mobaxtermImportPreview";
import {
  PUTTY_LOCATED_KEYS,
  PUTTY_PREVIEW,
  PUTTY_PREVIEW_MISSING,
  PUTTY_SESSION_COUNT,
} from "./puttyImportPreview";
import { SSH_CONFIG_CONNECTIONS } from "./sshConfigImportPreview";
import { HOST_PLATFORM, INSTALLED_PLUGINS, NATIVE_PLUGIN_TRUST } from "./installedPlugins";
import {
  EDITOR_PICKER_ROWS,
  NAMED_CREDENTIALS,
  SSH_DIR_ENTRIES,
  SSH_KEY_VALID,
} from "./editorPickers";
import { BUILTIN_CONNECTION_TYPES, TEST_HOSTS, TEST_SERIAL_PORTS } from "./builtinConnectionTypes";
import { type MockDesktop, sendDesktopFrame, subscribeDesktopFrames } from "./remoteDesktopFrames";

/** Per-test knobs the spec sets before the app boots. */
export interface VisualScenario {
  /** Settings fields laid over the fresh-install document (#6525). */
  settingsOverrides?: Record<string, unknown>;
  /** Credential store mode/status reported at startup. */
  credentialStore?: {
    mode: "master_password" | "os_keychain" | "none";
    status: "unlocked" | "locked" | "unavailable";
    /** Whether a storage choice was recorded (#5187); omitted: unknown. */
    storageChosen?: boolean;
  };
  /** Seed the sidebars with populated fixture rows (default true). */
  populated?: boolean;
  /**
   * With `populated: false`, still list the remote agents (and their
   * `agentDefinitions`): a profile whose saved connections all live on agents (#9171).
   */
  agentsOnly?: boolean;
  /**
   * Seed confirmed imported workspace commands (#4445): `ws-1` holds two of
   * them, and one more key matches no saved workspace.
   */
  importConfirmations?: boolean;
  /**
   * `ws-1` is the imported workspace with its two commands still held, none
   * confirmed (#8545): its row carries the held mark.
   */
  importHeld?: boolean;
  /** The `tunnels` and `services` regions (#6028): servicesGallery.spec.ts. */
  serviceData?: { tunnels: unknown; services: unknown };
  /** Answer `list_network_interfaces` with these instead of one LAN address. */
  networkInterfaces?: { name: string; addr: string }[];
  /** The lab agent lists its machine's addresses (`hostAddresses`, #6086). */
  agentAddresses?: boolean;
  /** Run as a portable copy (`get_app_mode`, #7200): Master password is recommended. */
  portable?: boolean;
  /** Answer `get_embedded_server_activity` with this. */
  serverActivity?: unknown;
  /** Answer `get_service_events` with these, by service id (#6028, slice 9). */
  serviceEvents?: Record<string, unknown[]>;
  /** The open windows `list_windows` reports (#9916); only "main" when omitted. */
  windows?: WindowInfo[];
  /**
   * The lab agent is expanded with a small folder tree, for the shared filter
   * on agent folders and its highlight (#6848).
   */
  agentFilterTree?: boolean;
  /** The lab agent is connected and too old to read the access log of (#3453). */
  oldAgent?: boolean;
  /** The lab agent is connected and one minor version behind the desktop (#6901). */
  outdatedAgent?: boolean;
  /** The lab agent holds a saved serial connection, "Bench board" (#6956). */
  agentSerialDefinition?: boolean;
  /** The whole `agents` region instead of the default agents (#7215: README screenshots). */
  agentsView?: unknown;
  /** Each listed agent's last connect error, by agent id (#6591). */
  agentErrors?: Record<string, string>;
  /** Agents with `agentErrors` to show expanded (#7262: the expanded not-installed row). */
  agentErrorsExpanded?: string[];
  /** The connected lab agent was installed unverified: it carries the badge (#7880). */
  unverifiedAgent?: boolean;
  /** Fields that replace the lab agent's own, e.g. a long id-like name (#8042). */
  labAgent?: Record<string, unknown>;
  /** Agents whose link dropped and is being reconnected, expanded (#7125). */
  agentReconnecting?: string[];
  /** Live sessions on each agent, by agent id (#7039: the update strip's session list). */
  agentSessions?: Record<string, unknown[]>;
  /** Expand each agent that has `agentSessions`, so its "Active sessions" show (#7124). */
  agentSessionsExpanded?: boolean;
  /**
   * Seed saved connections whose schema secrets are stored (#4431): a plugin
   * connection with stored token fields and an SSH connection whose inline
   * jump-host hop has a stored password, with real-shaped connection types.
   */
  storedSecrets?: boolean;
  /**
   * Seed a serial, an RDP, a VNC and a jump-host SSH connection with their real
   * bare-word choices, and answer agent setup's architecture check (#6036).
   */
  choiceHelp?: boolean;
  /** Keep `detect_agent_arch` pending, so the setup dialog stays detecting (#6647). */
  agentSetupDetectHold?: boolean;
  /**
   * Answer the plugin file picker, `preview_plugin` and `assess_plugin_trust`
   * with an update whose preview carries an access diff (#4418).
   */
  pluginUpdate?: boolean;
  /**
   * Answer the plugin file picker, `preview_plugin` and `assess_plugin_trust`
   * with a fresh install of an unsigned JavaScript protocol parser (#6923).
   */
  pluginJsInstall?: boolean;
  /** `list_plugins` answers with one plugin of each detail-tab shape (#6513). */
  installedPlugins?: boolean;
  /**
   * Seed key files in `~/.ssh`, shared credentials, and two SSH connections
   * for the editor's key and credential pickers, and offer the SSH type (#6513).
   */
  editorPickers?: boolean;
  /** Offer the SSH connection type, so an SSH connection's editor shows its type (#6117). */
  sshType?: boolean;
  /** Answer these commands with these values (#6056, #6057). */
  answers?: Record<string, unknown>;
  /**
   * Answer these commands by their `path` argument (#9154): a folder listing
   * per folder. A path missing here falls back to {@link answers}.
   */
  answersByPath?: Record<string, Record<string, unknown>>;
  /**
   * Why writing every session transcript fails now (#8817), as the backend's
   * `session_logging_status` reports it; unset while writes succeed.
   */
  sessionLogWriteError?: string;
  /** Why starting a session log fails now (#10113); unset while it starts. */
  sessionLogStartError?: string;
  /** More saved connections for the `connections` region (#6461). */
  extraConnections?: unknown[];
  /** More folders for the `connections` region (#6842). */
  extraFolders?: unknown[];
  /**
   * How `duplicate_connection` reports the original's secrets (#6841);
   * default "copied". The copy itself is folded into the `connections` region.
   */
  duplicateSecrets?: "copied" | "none" | "notCopied";
  /** Reject these commands with these errors, as the backend does on a failure (#6479). */
  rejects?: Record<string, unknown>;
  /**
   * Reject `save_connection` for the connections of these names with these
   * errors, so an import goes through only in part (#7197).
   */
  rejectSaves?: Record<string, unknown>;
  /** Never answer these commands, to hold a panel in its loading state (#6502). */
  pending?: string[];
  /** The allowed programs (#6057). */
  allowedPrograms?: string[];
  /** The file the open dialog picks, and its text (#5818). */
  openFile?: { path: string; text: string };
  /**
   * What Import connections (JSON) answers (#8700): `preview_import`'s
   * preview and `import_connections_with_credentials`' result.
   */
  jsonImport?: { preview?: unknown; result?: unknown };
  /** The header `read_backup_header` answers for the picked file (#8081). */
  backupHeader?: {
    createdAt: string;
    appVersion: string;
    encrypted: boolean;
    needsPassphrase: boolean;
  };
  /** Answer the automation and schedule lists with these (#5818). */
  automationData?: {
    automations?: unknown[];
    /** The Automations list's folders (#7907). */
    folders?: unknown[];
    runs?: unknown[];
    schedules?: { paused: boolean; schedules: unknown[] };
  };
  /** Allow automations to start local programs, so that each is asked about. */
  localProcessAsk?: boolean;
  /** Turn "Allow experimental features" off. */
  experimentalOff?: boolean;
  /** What `check_local_process` says beside the program and its file (#6019). */
  localProcess?: {
    remember?: "program" | "command" | "nothing";
    imported?: string[];
    interpreter?: boolean;
  };
  /** Turn "Allow automations to run local programs" on. */
  localProgramsOn?: boolean;
  /**
   * Answer `discover_mobaxterm_configs` with a found configuration and
   * `preview_mobaxterm_import` with a mixed preview (#4850).
   */
  mobaxtermImport?: boolean;
  /**
   * Answer `discover_putty_sessions` with saved sessions on this computer and
   * `preview_putty_import` with a mixed preview (#6583).
   */
  puttyImport?: boolean;
  /**
   * With `puttyImport`: no PuTTY sessions on this computer; the picked `.reg`
   * export comes from another computer whose key files and COM port are not
   * here, and `locate_import_key_files` finds two of the keys (#7196).
   */
  puttyImportMissing?: boolean;
  /**
   * Answer `import_ssh_config_connections` with direct, ProxyJump and
   * ProxyCommand hosts carrying import warnings (#7820).
   */
  sshConfigImport?: boolean;
  /**
   * Answer `create_connection` with {@link VISUAL_SESSION_ID}, so a terminal
   * tab gets a live session the spec feeds output to through `emit` (#4949).
   */
  terminal?: boolean;
  /**
   * A remote-desktop canvas gets this desktop as its first frame (#6934): the
   * frame channel answers `remote_desktop_request_full_frame` with it. Without
   * it no frame arrives, so a session stays on its first-frame wait.
   */
  remoteDesktop?: MockDesktop;
  /**
   * `create_connection` never resolves, so a tab stays on its connect overlay
   * (#5068) — except host `fail.example` (rejects: auth refused),
   * `timeout.example` (rejects with the typed `timeout` code),
   * `refused.example` (rejects with the typed `refused` code, #5183) and
   * `rejected.example` (rejects with the typed `auth_failed` code, #6485),
   * the Docker attach targets `missing-web` (`not_found`), `stopped-web`
   * (`not_running`; asked to start it, the engine refuses, #6993), the
   * Compose service `shop/web` (`not_running`, #9503),
   * `docker-down` (`runtime_unavailable`, #6588) and `podman-down` (the
   * same, for a Podman connection, #6993), the
   * serial port `/dev/tty.missing` (`not_found`, #6631), the serial port
   * `/dev/ttyS-denied` (`permission_denied`), the new-container image
   * `ubuntuu:22.04` (`image_unavailable`), the Podman container
   * `podman-slow` and the WSL distribution `Debian-slow` (`timeout`, #8754),
   * and
   * the SSH hosts `badkey.example` (`key_missing`, #7900), `nokey.example`
   * (`key_missing` for a blank key path), `oldkey.example` (`key_unusable`)
   * `oldswitch.example`
   * (`no_common_algorithm`, #6589), `untrusted.example` (`host_key_untrusted`,
   * a rejected trust prompt) and `revoked.example` (`host_key_revoked` with
   * the refused key, #7859).
   */
  connectOverlay?: boolean;
  /** Seed one live SSH host monitor ({@link MONITOR_KEY}) for Open Connections (#4949). */
  monitoring?: boolean;
  /**
   * Every status-bar item at once (#6390): an SSH type that monitors, a live
   * monitor on {@link BUSY_SESSION_ID} with a long host and every metric chip
   * shown. The spec opens the SSH tab on that session.
   */
  statusBarBusy?: boolean;
  /** Seed root connections (#5008) and folders (#5020) with icon colours and emoji. */
  iconStyles?: boolean;
  /**
   * Connections saved on agents, by agent id (#6878, #6945): each listed agent
   * shows expanded with these definitions.
   */
  agentDefinitions?: Record<string, unknown[]>;
  /**
   * The agents of {@link VisualScenario.agentDefinitions} report capabilities
   * with the built-in Shell, Serial and Docker types, so an agent connection's
   * editor has a Type to show (#9892).
   */
  agentConnectionTypes?: boolean;
  /**
   * Seed the file-browser region's local pane and `local_list_dir` with
   * {@link LOCAL_ENTRIES}, and offer a browsable local type, so the file
   * browser has rows (#5591).
   */
  fileListing?: boolean;
  /** The folder the seeded local file browser shows (default `/home/visual`, #8119). */
  fileBrowserPath?: string;
  /**
   * The `file-browser` region as the backend holds it, for a spec that shows
   * a session (remote) listing in the sidebar (#8930).
   */
  fileBrowserView?: Record<string, unknown>;
  /** The `transfers` region (#6543): the Transfers panel's rows, by transfer id. */
  transfers?: Record<string, unknown>;
  /**
   * The real first launch (#6582): the one-time file-manager offer has not
   * been shown yet, so it is due once the crash checks are done and a
   * connection is saved (#6578).
   */
  firstLaunch?: boolean;
  /**
   * `get_connection_types` answers with the real built-in types and their
   * schemas ({@link BUILTIN_CONNECTION_TYPES}), and `test_connection` answers by
   * host ({@link TEST_HOSTS}) or serial port ({@link TEST_SERIAL_PORTS}): the
   * editor's Test states (#6648, #9107).
   */
  builtinTypes?: boolean;
}

declare global {
  interface Window {
    __VISUAL_SCENARIO__?: VisualScenario;
    /** Commands the app invoked that the mock has no explicit answer for. */
    __VISUAL_UNHANDLED__?: string[];
    /**
     * Every command the app invoked, in order (`intent_dispatch:<kind>` for an
     * intent), so a check can compare what two triggers of one action did.
     */
    __VISUAL_INVOKED__?: string[];
    /** Made-up backend log entries `get_logs` answers with (Log Viewer, #7019). */
    __VISUAL_LOGS__?: unknown[];
    /** `false` releases the connect-overlay scenario's held session folds (#5068). */
    __VISUAL_HOLD_CONNECT__?: boolean;
    /** Connect ids the app cancelled with `cancel_connecting` (#5081). */
    __VISUAL_CANCELLED_CONNECTS__?: string[];
    /** Every PTY resize the app sent, in order (#5065). */
    __VISUAL_RESIZES__?: { sessionId: string; cols: number; rows: number }[];
    /** `sessionId:intervalMs` of every refresh-interval change the app asked for (#4949). */
    __VISUAL_MONITOR_INTERVALS__?: string[];
  }
}

type Args = Record<string, unknown> | undefined;

const STAMP = "2026-10-01T12:00:00Z";

/**
 * What `unlock_credential_store` rejects with for a wrong master password
 * (#9322): the generated wire type with the `wrongMasterPassword` flag set, so
 * the unlock dialog takes the same branch it takes against the real backend.
 * The backend's message is its `WRONG_MASTER_PASSWORD_MESSAGE`, which the
 * catalog entry repeats word for word.
 */
const WRONG_MASTER_PASSWORD_UNLOCK_ERROR = {
  message: t("savedPasswords.wrongMasterPassword"),
  corrupted: false,
  unreadable: false,
  wrongMasterPassword: true,
} satisfies UnlockCredentialStoreError;

/** A small home folder for the file browser's selected-row check (#5591). */
const LOCAL_ENTRIES = [
  { name: "projects", isDirectory: true, size: 0 },
  { name: "notes.md", isDirectory: false, size: 1834 },
  { name: "report.pdf", isDirectory: false, size: 482113 },
].map((e) => ({ ...e, path: `/home/visual/${e.name}`, modified: STAMP, permissions: null }));

/** Workspaces with names long enough to expose premature truncation (#4709). */
const WORKSPACES = [
  { id: "ws-1", name: "test", connectionCount: 3 },
  { id: "ws-2", name: "sshtest", connectionCount: 1 },
  { id: "ws-3", name: "a-workspace-with-a-reasonably-long-name", connectionCount: 2 },
];

/** Automations of every row shape: typed, stepped with a long name, armed, off, failed (#5818). */
const AUTOMATIONS = [
  {
    id: "m-1",
    name: "Deploy staging",
    description: "Pull, build and restart the web tier",
    tags: ["ops"],
    steps: [
      {
        kind: "type-keys",
        chunks: [{ data: "git pull\r", delayMs: 0 }],
        timing: "recorded",
        recorded: true,
      },
    ],
    triggers: [],
    createdAt: STAMP,
    updatedAt: STAMP,
  },
  {
    id: "wf-1",
    name: "Nightly backup of the Frankfurt database replica",
    tags: [],
    steps: [{ kind: "send-command", command: "./backup.sh" }],
    triggers: [],
    createdAt: STAMP,
    updatedAt: STAMP,
  },
  {
    id: "wf-2",
    name: "Answer the confirmation on match",
    tags: [],
    steps: [{ kind: "send-command", command: "yes" }],
    triggers: [{ kind: "on-output-match", connectionIds: ["conn-1"], pattern: "Continue?" }],
    createdAt: STAMP,
    updatedAt: STAMP,
  },
  {
    id: "wf-3",
    name: "Nightly cleanup",
    tags: [],
    steps: [{ kind: "wait", delayMs: 500 }],
    triggers: [{ kind: "on-connect", connectionIds: ["conn-1"] }],
    triggersEnabled: false,
    createdAt: STAMP,
    updatedAt: STAMP,
  },
  {
    // Five steps of every width, one that will not run without the experimental switch.
    id: "wf-4",
    name: "Release",
    description: "Build, check and announce a release",
    tags: ["release", "ops"],
    steps: [
      {
        kind: "type-keys",
        chunks: [
          { data: "git fetch --all --prune", delayMs: 0 },
          { data: "\r", delayMs: 180 },
        ],
        timing: "fixed",
        fixedDelayMs: 25,
        recorded: true,
      },
      {
        kind: "send-command",
        command: "make -C /srv/release/current build test package ENV=${env} JOBS=16 VERBOSE=1",
        retry: { count: 3, delayMs: 1000, backoff: "exponential" },
        continueOnError: true,
      },
      { kind: "wait-for-output", pattern: "Build (OK|DONE)", isRegex: true, timeoutMs: 60000 },
      {
        kind: "conditional",
        condition: { left: "${env}", op: "eq", right: "prod" },
        then: [{ kind: "wait", delayMs: 1200 }],
      },
      { kind: "run-local-process", program: "notify-send", args: ["released", "${env}"] },
    ],
    triggers: [{ kind: "hotkey", binding: "Ctrl+Alt+R" }],
    parameters: [{ name: "env", type: "enum", options: ["dev", "prod"], default: "dev" }],
    createdAt: STAMP,
    updatedAt: STAMP,
  },
];

const AUTOMATION_RUNS = [
  {
    id: "run-1",
    automationId: "wf-1",
    automationName: "Nightly backup of the Frankfurt database replica",
    startedAt: STAMP,
    endedAt: STAMP,
    status: "failed",
    stepsCompleted: 0,
    total: 1,
    error: "timed out",
    targetLabel: "db-1",
    origin: "scheduled",
  },
];

const SCHEDULES = {
  paused: false,
  schedules: [
    {
      id: "sch-1",
      name: "Backup every night",
      running: false,
      action: { kind: "automation", automationId: "wf-1" },
      targets: { kind: "connections", connectionIds: [] },
      rule: { kind: "daily", time: "02:00" },
      missedRuns: "skip",
      enabled: true,
      createdAt: STAMP,
      updatedAt: STAMP,
    },
  ],
};

/**
 * Row data for the sidebars the wire fixtures leave empty (#4954), with names
 * long enough to be cut at the minimum sidebar width so the row checks can see
 * a cut name keep its tooltip.
 */
const LONG_CONNECTION = {
  id: "Work/Production database replica in the Frankfurt datacenter",
  name: "Production database replica in the Frankfurt datacenter",
  folderId: "Work",
  config: { type: "local", config: {} },
};

const AGENT_SETTINGS = {
  enableDocker: true,
  enableFileBrowser: true,
  enableMonitoring: true,
  logLevel: "info",
  persistentScrollbackBufferSizeMb: 1,
  startingDirectory: "~",
  verboseTracing: false,
};

function agentRow(id: string, name: string, connectionState: string, lastError?: string) {
  return {
    id,
    name,
    ...(lastError ? { lastError } : {}),
    config: {
      host: `${id}.example.com`,
      port: 22,
      username: "ops",
      authMethod: "password",
      allowSelfUpdate: false,
      updateStrategy: "immediate",
    },
    agentSettings: AGENT_SETTINGS,
    isExpanded: false,
    connectionState,
  };
}

/** The `agents` region: one connected and one dropped remote agent. */
const AGENTS_VIEW = {
  agents: [
    agentRow("agent-lab", "Raspberry Pi in the lab behind the office firewall", "connected"),
    agentRow("agent-edge", "Edge gateway in the Frankfurt datacenter rack", "disconnected"),
    // A failed connect says why under its header (#6160).
    agentRow(
      "agent-down",
      "Build server behind the VPN",
      "disconnected",
      "[thub-code:unreachable] connect timed out"
    ),
  ],
  sessions: {},
  definitions: {},
  folders: {},
};

/** An agent's capabilities with the built-in Shell, Serial and Docker types (#9892). */
const AGENT_TYPE_CAPABILITIES = {
  connectionTypes: BUILTIN_CONNECTION_TYPES.filter((t) =>
    ["local", "serial", "docker"].includes(t.typeId)
  ),
  maxSessions: 10,
  availableShells: ["bash", "zsh"],
  availableSerialPorts: [],
  availableDockerImages: [],
};

/** A saved serial connection on the lab agent (#6956). */
const AGENT_SERIAL_DEFINITION = {
  id: "def-bench",
  name: "Bench board",
  sessionType: "serial",
  config: { port: "/dev/ttyUSB9", baudRate: "115200" },
  persistent: false,
  folderId: null,
};

/** An agent definition row for the icon-style scenario (#5021). */
function agentDefinition(id: string, name: string, style: Record<string, string>) {
  return {
    id,
    name,
    sessionType: "shell",
    config: {},
    persistent: false,
    folderId: null,
    ...style,
  };
}

/**
 * The `agents` region for the icon-style scenario (#5021): the connected lab
 * agent expanded, with an emoji definition and a palette-coloured one.
 */
const ICON_STYLE_AGENTS_VIEW = {
  ...AGENTS_VIEW,
  agents: AGENTS_VIEW.agents.map((a) => (a.id === "agent-lab" ? { ...a, isExpanded: true } : a)),
  definitions: {
    "agent-lab": [
      agentDefinition("agent-def-emoji", "Lab shell", { iconEmoji: "\u{1F9EA}" }),
      agentDefinition("agent-def-green", "Lab serial console", { iconColor: "green" }),
    ],
  },
};

/**
 * The `agents` region for the agent-filter scenario (#6848): the connected lab
 * agent expanded, with a "Bench racks" folder holding a subfolder and
 * connections, and an unrelated folder beside it.
 */
const AGENT_FILTER_TREE_VIEW = {
  ...AGENTS_VIEW,
  agents: AGENTS_VIEW.agents.map((a) => (a.id === "agent-lab" ? { ...a, isExpanded: true } : a)),
  definitions: {
    "agent-lab": [
      { ...agentDefinition("agent-def-uart", "UART console", {}), folderId: "agent-f-racks" },
      { ...agentDefinition("agent-def-probe", "Probe shell", {}), folderId: "agent-f-left" },
      {
        ...agentDefinition("agent-def-desc", "Bench power", {}),
        description: "Relay board on the racks",
      },
      { ...agentDefinition("agent-def-home", "Home shell", {}), folderId: "agent-f-misc" },
    ],
  },
  folders: {
    "agent-lab": [
      { id: "agent-f-racks", name: "Bench racks", parentId: null, isExpanded: false },
      { id: "agent-f-left", name: "Left shelf", parentId: "agent-f-racks", isExpanded: false },
      { id: "agent-f-misc", name: "Misc", parentId: null, isExpanded: false },
    ],
  },
};

const TUNNEL_STATS = {
  bytesSent: 2048,
  bytesReceived: 8192,
  activeConnections: 1,
  totalConnections: 3,
};

/** The `tunnels` region: a running local forward and a stopped dynamic one. */
const TUNNELS_VIEW = {
  tunnels: [
    {
      id: "tun-db",
      name: "Postgres on the production database replica",
      sshConnectionId: "Work/Build Box",
      tunnelType: {
        type: "local",
        config: { localHost: "127.0.0.1", localPort: 15432, remoteHost: "db", remotePort: 5432 },
      },
      autoStart: false,
      reconnectOnDisconnect: true,
    },
    {
      id: "tun-socks",
      name: "SOCKS proxy through the build box for the staging network",
      sshConnectionId: "Work/Build Box",
      tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
      autoStart: false,
      reconnectOnDisconnect: false,
    },
  ],
  states: {
    "tun-db": { tunnelId: "tun-db", status: "connected", stats: TUNNEL_STATS },
  },
};

/** Embedded services: a running HTTP share and a stopped FTP server. */
const EMBEDDED_SERVERS = [
  {
    id: "srv-http",
    name: "Release artifacts for the staging deployment",
    serverType: "http",
    rootDirectory: "/home/visual/releases",
    bindHost: "127.0.0.1",
    port: 8080,
    autoStart: false,
    readOnly: true,
  },
  {
    id: "srv-ftp",
    name: "Firmware images for the lab devices",
    serverType: "ftp",
    rootDirectory: "/home/visual/firmware",
    bindHost: "0.0.0.0",
    port: 2121,
    autoStart: false,
    readOnly: false,
  },
];

const EMBEDDED_SERVER_STATES = [
  {
    serverId: "srv-http",
    status: "running",
    stats: { activeConnections: 0, totalConnections: 2, bytesSent: 4096, bytesReceived: 512 },
    startedAt: STAMP,
  },
];

/** HTTP monitors: a healthy running one and a paused one, both with long URLs. */
const HTTP_MONITORS = [
  {
    config: {
      id: "mon-api",
      url: "https://api.staging.example.com/v2/health/readiness",
      intervalMs: 30000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 5000,
    },
    running: true,
    paused: false,
    lastResult: {
      monitorId: "mon-api",
      statusCode: 200,
      latencyMs: 42,
      ok: true,
      timestampMs: Date.parse(STAMP),
    },
  },
  {
    config: {
      id: "mon-docs",
      url: "https://documentation.internal.example.com/status",
      intervalMs: 60000,
      method: "HEAD",
      expectedStatus: 200,
      timeoutMs: 5000,
    },
    running: true,
    paused: true,
    lastResult: null,
  },
];

/**
 * A representative slice of the backend's built-in serial `/dev` scan prefixes
 * (`crates/core/src/session/serial.rs`), which a fresh install seeds into settings, so
 * Settings ▸ Serial renders its real layout (#5712).
 */
const BUILTIN_SERIAL_PREFIXES = [
  "ttyAMA",
  "ttyAM",
  "ttyS",
  "uart",
  "serial",
  "ttyTHS",
  "ttyTCU",
  "ttymxc",
  "ttyLP",
  "ttyPS",
  "ttyMSM",
  "ttyHS",
  "ttyAML",
  "ttySAC",
  "ttySC",
  "ttyMV",
  "ttyATH",
  "ttyAS",
  "ttyLF",
  "ttyAT",
  "ttySIF",
  "ttyGS",
  "ttyRPMSG",
  "rfcomm",
  "ttyPSC",
  "ttyLTQ",
  "ttyTX",
  "ttyAPP",
  "ttyWMT",
  "ttyCL",
  "ttySA",
  "ttyPCH",
  "ttyNVT",
  "ttyRDA",
  "ttyOWL",
  "ttyLXU",
  "ttyUSI",
  "ttySUP",
  "ttyPIC",
];

/**
 * What `fetch_plugin_index` answers (#9986): the default index, verified, with
 * nothing listed yet, so Settings ▸ Plugins ▸ Add a plugin shows its empty
 * catalog. A spec covers a failed load with `rejects.fetch_plugin_index`.
 */
const EMPTY_PLUGIN_INDEX = {
  url: "https://raw.githubusercontent.com/armaxri/termiHub/main/docs/plugin-index/index.json",
  isDefault: true,
  signature: "verified",
  entries: [],
};

/**
 * A fresh-install settings document (the backend's seed baseline), with the
 * experimental sidebars switched on so every sidebar can be captured and the
 * first-launch shell-integration banner dismissed so it does not cover the
 * status bar in every screenshot. A first-use capture boots with
 * `experimentalOff`, as a real first launch has it (#9986).
 */
const FRESH_SETTINGS = {
  version: "2",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
  experimentalFeaturesEnabled: true,
  serialPortScanPrefixes: BUILTIN_SERIAL_PREFIXES.map((prefix) => ({
    prefix,
    enabled: true,
    builtIn: true,
  })),
  shellIntegration: {
    entries: [],
    fallback: "picker",
    firstLaunchBannerDismissed: true,
    linuxFileManagers: { kde: false, nautilus: false, thunar: false },
    openInNewWindow: false,
    registered: false,
  },
};

/** A held command long enough to expose wrapping in the confirmations list. */
const LONG_COMMAND =
  "ssh -o StrictHostKeyChecking=accept-new deploy@build-server-with-a-long-hostname.example.com " +
  '"cd /srv/app && ./scripts/release.sh --environment=staging --verbose"';

/** `ws-1` as an imported workspace whose tabs hold commands (#4434). */
const IMPORTED_WORKSPACE = {
  id: "ws-1",
  name: "test",
  tabGroups: [
    {
      name: "Main",
      layout: {
        type: "leaf",
        tabs: [
          { title: "Build", pendingInitialCommand: "make deploy" },
          { title: "Release", pendingInitialCommand: LONG_COMMAND },
        ],
      },
    },
  ],
};

/**
 * The settings with `IMPORTED_WORKSPACE`'s commands confirmed (sha256 of each
 * command's exact text, as `importedCommandKey` computes it) plus a stale key.
 */
const IMPORT_CONFIRMED_SETTINGS = {
  ...FRESH_SETTINGS,
  workspaceImportAllowlist: [
    "cmd:c28716624ab42f2fdbc840b2e95f7541211a11a2513c53f6b4f89a724ba55c6b",
    "cmd:7ddd5e3b188edce0a853e811ccabf50b1d13fa88e67b027ff9780a2493f928c6",
    `cmd:${"ab".repeat(32)}`,
  ],
};

/**
 * The SSH schema's Connection and Authentication groups (host, port, username,
 * method, password, key path, save credentials), taken from the real backend
 * schema in `builtinConnectionTypes.json` rather than typed by hand, so the
 * editor and the jump-host cards render what the app renders and cannot drift
 * from it (#10057). CI fails when that file is stale (#6663).
 */
const SSH_GROUPS = (() => {
  const ssh = BUILTIN_CONNECTION_TYPES.find((t) => t.typeId === "ssh");
  const groups = (ssh?.schema.groups ?? []).filter(
    (g) => g.key === "connection" || g.key === "authentication"
  );
  if (groups.length !== 2) throw new Error("builtinConnectionTypes.json: no SSH address groups");
  return groups;
})();

const CAPABILITIES = { monitoring: false, fileBrowser: false, resize: true, persistent: false };

/** A local shell type that can browse files, for the file browser's rows (#5591). */
const LOCAL_BROWSABLE_TYPE = {
  typeId: "local",
  displayName: "Local shell",
  icon: "terminal",
  schema: { groups: [] },
  capabilities: { ...CAPABILITIES, fileBrowser: true },
};

const option = (value: string, label: string) => ({ value, label });

/** The backends' bare-word choices as their schemas send them (#6036). */
const CHOICE_HELP_TYPES = [
  {
    typeId: "ssh",
    displayName: "SSH",
    icon: "terminal",
    schema: { groups: SSH_GROUPS },
    capabilities: CAPABILITIES,
  },
  {
    typeId: "serial",
    displayName: "Serial",
    icon: "cable",
    schema: {
      groups: [
        {
          key: "connection",
          label: "Connection",
          fields: [
            { key: "port", label: "Port", fieldType: { type: "text" }, required: true },
            {
              key: "parity",
              label: "Parity",
              fieldType: {
                type: "select",
                options: [option("none", "None"), option("odd", "Odd"), option("even", "Even")],
              },
              required: true,
              default: "none",
            },
            {
              key: "flowControl",
              label: "Flow control",
              fieldType: {
                type: "select",
                options: [
                  option("none", "None"),
                  option("hardware", "Hardware (RTS/CTS)"),
                  option("software", "Software (XON/XOFF)"),
                ],
              },
              required: true,
              default: "none",
            },
          ],
        },
      ],
    },
    capabilities: CAPABILITIES,
  },
  {
    typeId: "rdp",
    displayName: "RDP",
    icon: "monitor",
    schema: {
      groups: [
        {
          key: "connection",
          label: "Connection",
          fields: [
            { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
            {
              key: "securityMode",
              label: "Security",
              description: "Will not connect? Try Auto, then TLS.",
              fieldType: {
                type: "select",
                options: [
                  option("auto", "Auto (recommended)"),
                  option("nla", "NLA (CredSSP)"),
                  option("tls", "TLS"),
                ],
              },
              required: false,
              default: "auto",
            },
          ],
        },
      ],
    },
    capabilities: CAPABILITIES,
  },
  {
    typeId: "vnc",
    displayName: "VNC",
    icon: "monitor",
    schema: {
      groups: [
        {
          key: "connection",
          label: "Connection",
          fields: [
            { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
            {
              key: "preferredEncoding",
              label: "Encoding",
              fieldType: {
                type: "select",
                options: [option("zrle", "ZRLE (compressed)"), option("raw", "Raw (uncompressed)")],
              },
              required: false,
              default: "zrle",
            },
            // A toggle row, for the editor's toggle-distance check (#6732).
            {
              key: "savePassword",
              label: "Save credentials",
              description: "Store credentials for automatic login",
              fieldType: { type: "boolean" },
              required: false,
            },
          ],
        },
      ],
    },
    capabilities: CAPABILITIES,
  },
];

/** The connections whose choices the choice-help gallery opens (#6036). */
const CHOICE_HELP_ROWS = [
  {
    id: CHOICE_HELP_CONNECTIONS.serial,
    name: "Bench console",
    folderId: "Work",
    config: {
      type: "serial",
      config: { port: "/dev/ttyUSB0", parity: "even", flowControl: "hardware" },
    },
  },
  {
    id: CHOICE_HELP_CONNECTIONS.rdp,
    name: "Build desktop",
    folderId: "Work",
    config: { type: "rdp", config: { host: "build-win.example.com", securityMode: "nla" } },
  },
  {
    id: CHOICE_HELP_CONNECTIONS.vnc,
    name: "Lab screen",
    folderId: "Work",
    config: { type: "vnc", config: { host: "lab-screen.example.com", preferredEncoding: "raw" } },
  },
  {
    id: CHOICE_HELP_CONNECTIONS.hop,
    name: "Behind gateway",
    folderId: "Work",
    config: {
      type: "ssh",
      config: {
        host: "10.30.0.7",
        port: 22,
        username: "deploy",
        authMethod: "key",
        proxyJump: [{ host: "gateway.example.com", port: 22, username: "ops", authMethod: "key" }],
      },
    },
  },
];

/** Connection types for the stored-secrets editor surfaces (#4431). */
const STORED_SECRET_TYPES = [
  {
    typeId: "ssh",
    displayName: "SSH",
    icon: "terminal",
    schema: { groups: SSH_GROUPS },
    capabilities: CAPABILITIES,
  },
  {
    typeId: "plugin:visual:api",
    displayName: "Metrics API",
    icon: "plug",
    schema: {
      groups: [
        {
          key: "connection",
          label: "Connection",
          fields: [
            { key: "endpoint", label: "Endpoint", fieldType: { type: "text" }, required: true },
            { key: "apiToken", label: "API Token", fieldType: { type: "password" } },
            { key: "signingSecret", label: "Signing Secret", fieldType: { type: "password" } },
          ],
        },
      ],
    },
    capabilities: CAPABILITIES,
  },
];

/**
 * Root connections carrying a per-connection icon colour and/or emoji (#5008):
 * an emoji-only row, palette colours, an emoji that overrides a colour, and a
 * near-black custom hex the renderer must lighten to stay legible in Dark.
 */
export const ICON_STYLE_ROWS = [
  {
    id: "icon-emoji",
    name: "Prod web",
    folderId: null,
    config: { type: "ssh", config: { host: "web.prod.example.com" } },
    iconEmoji: "\u{1F680}",
  },
  {
    id: "icon-red",
    name: "Prod database",
    folderId: null,
    config: { type: "ssh", config: { host: "db.prod.example.com" } },
    iconColor: "red",
  },
  {
    id: "icon-teal-emoji",
    name: "Docker host",
    folderId: null,
    config: { type: "ssh", config: { host: "docker.example.com" } },
    iconColor: "teal",
    iconEmoji: "\u{1F433}",
  },
  {
    id: "icon-yellow",
    name: "Staging",
    folderId: null,
    config: { type: "local", config: { shell: "zsh" } },
    iconColor: "yellow",
  },
  {
    id: "icon-custom-dark",
    name: "Custom near-black",
    folderId: null,
    config: { type: "ssh", config: { host: "lab.example.com" } },
    iconColor: "#202020",
  },
];

/**
 * Root folders carrying an icon colour and/or emoji (#5020): an emoji folder,
 * a palette colour, and a near-black custom hex the renderer must lighten.
 */
export const ICON_STYLE_FOLDERS = [
  {
    id: "Containers",
    name: "Containers",
    parentId: null,
    isExpanded: false,
    iconEmoji: "\u{1F4E6}",
  },
  { id: "Customers", name: "Customers", parentId: null, isExpanded: false, iconColor: "purple" },
  { id: "Lab", name: "Lab", parentId: null, isExpanded: false, iconColor: "#1a1a1a" },
];

const STORED_SECRET_ROWS = [
  {
    id: STORED_SECRET_CONNECTIONS.plugin,
    name: "Metrics API",
    folderId: "Work",
    config: {
      type: "plugin:visual:api",
      config: { endpoint: "https://metrics.internal.example.com/v2" },
    },
  },
  {
    id: STORED_SECRET_CONNECTIONS.hop,
    name: "Behind Bastion",
    folderId: "Work",
    config: {
      type: "ssh",
      config: {
        host: "10.20.0.5",
        port: 22,
        username: "deploy",
        authMethod: "key",
        proxyJump: [
          {
            host: "bastion-with-a-long-hostname.example.com",
            port: 22,
            username: "ops",
            authMethod: "password",
          },
        ],
      },
    },
  },
  {
    id: STORED_SECRET_CONNECTIONS.password,
    name: "Web Server",
    folderId: "Work",
    config: {
      type: "ssh",
      config: { host: "web.example.com", port: 22, username: "www", authMethod: "password" },
    },
  },
  {
    id: STORED_SECRET_CONNECTIONS.passphrase,
    name: "Deploy Box",
    folderId: "Work",
    config: {
      type: "ssh",
      config: {
        host: "deploy.example.com",
        port: 22,
        username: "deploy",
        authMethod: "key",
        keyPath: "~/.ssh/id_ed25519",
        // Saving a passphrase turns this on, and key auth reads a stored
        // passphrase only when it is on (#10129).
        savePassword: true,
      },
    },
  },
];

/** The connection's own saved password / passphrase, by name only (#6965). */
const STORED_CONNECTION_SECRETS: Record<string, { password: boolean; keyPassphrase: boolean }> = {
  [STORED_SECRET_CONNECTIONS.password]: { password: true, keyPassphrase: false },
  [STORED_SECRET_CONNECTIONS.passphrase]: { password: false, keyPassphrase: true },
};

/** The stored field secret names — never values — each connection reports. */
const STORED_SECRET_KEYS: Record<string, { fields: string[]; hops: string[] }> = {
  [STORED_SECRET_CONNECTIONS.plugin]: { fields: ["apiToken", "signingSecret"], hops: [] },
  [STORED_SECRET_CONNECTIONS.hop]: {
    fields: [],
    hops: ["ops@bastion-with-a-long-hostname.example.com:22"],
  },
};

/** The `system-monitors` region: one live SSH host monitor at the default interval. */
const MONITORS_VIEW = {
  monitors: {
    [MONITOR_KEY]: {
      key: MONITOR_KEY,
      host: MONITOR_KEY,
      monitorSessionId: MONITOR_SESSION_ID,
      stats: null,
      loading: false,
      error: null,
      status: "live",
      sampleCount: 2,
      paused: false,
      intervalMs: 2000,
    },
  },
  statsCache: {},
};

/** A sample with every metric, some past their warning thresholds (#6390). */
const BUSY_STATS = {
  hostname: "build-box-01",
  uptimeSeconds: 86_400,
  loadAverage: [1.2, 0.9, 0.7],
  cpuUsagePercent: 42.5,
  memoryTotalKb: 16_000_000,
  memoryAvailableKb: 4_000_000,
  memoryUsedPercent: 75.2,
  diskTotalKb: 500_000_000,
  diskUsedKb: 455_000_000,
  diskUsedPercent: 91,
  osInfo: "Ubuntu 24.04",
  swapTotalKb: 2_000_000,
  swapUsedKb: 300_000,
  swapUsedPercent: 15,
  netRxBytesPerSec: 1_250_000,
  netTxBytesPerSec: 64_000,
  perCoreCpuPercent: [40, 45],
};

/** The `system-monitors` region of the busy status bar (#6390). */
const BUSY_MONITORS_VIEW = {
  monitors: {
    [BUSY_SESSION_ID]: {
      key: BUSY_SESSION_ID,
      host: BUSY_HOST,
      monitorSessionId: MONITOR_SESSION_ID,
      stats: BUSY_STATS,
      loading: false,
      error: null,
      status: "live",
      sampleCount: 5,
      paused: false,
      intervalMs: 2000,
    },
  },
  statsCache: {},
};

/**
 * The `settings` region's channels, and the last-check time a check stamped
 * (#8575). Like the backend, `check_for_updates` stamps `updates.lastCheckTime`
 * and folds it into the region, so Settings ▸ Updates can show "Up to date".
 * The stamp is fixed so screenshots don't change from run to run.
 */
const settingsRegion = {
  channels: [] as { onmessage?: (frame: unknown) => void }[],
  lastCheckTime: null as string | null,
};

/** The time every harness update check stamps. */
const CHECK_STAMP = "2026-12-09T00:14:18Z";

/** Stamp the last-check time and push the settings region to the page. */
function stampLastCheck(): void {
  settingsRegion.lastCheckTime = CHECK_STAMP;
  const frame = {
    kind: "snapshot" as const,
    region: "settings",
    version: ++version,
    view: settingsFor(window.__VISUAL_SCENARIO__ ?? {}),
  };
  for (const channel of settingsRegion.channels) channel.onmessage?.(frame);
}

function settingsFor(scenario: VisualScenario): unknown {
  const base = baseSettingsFor(scenario) as { updates?: Record<string, unknown> };
  if (!settingsRegion.lastCheckTime) return base;
  return { ...base, updates: { ...base.updates, lastCheckTime: settingsRegion.lastCheckTime } };
}

function baseSettingsFor(scenario: VisualScenario): unknown {
  const settings = scenario.importConfirmations ? IMPORT_CONFIRMED_SETTINGS : FRESH_SETTINGS;
  return {
    ...settings,
    ...(scenario.statusBarBusy
      ? { statusBarMetrics: ["cpu", "memory", "disk", "swap", "network"] }
      : {}),
    ...(scenario.experimentalOff ? { experimentalFeaturesEnabled: false } : {}),
    ...(scenario.firstLaunch
      ? {
          shellIntegration: {
            ...FRESH_SETTINGS.shellIntegration,
            firstLaunchBannerDismissed: false,
          },
        }
      : {}),
    ...(scenario.localProgramsOn ? { workflowLocalProcessEnabled: true } : {}),
    ...(scenario.allowedPrograms
      ? { workflowLocalProcessAllowlist: scenario.allowedPrograms }
      : {}),
    ...(scenario.localProcessAsk ? { workflowLocalProcessEnabled: true } : {}),
    ...scenario.settingsOverrides,
  };
}

/** A saved connection as the region carries it, as far as the mock reads it. */
interface ConnectionRow {
  id: string;
  folderId: string | null;
}

/** The copies `duplicate_connection` made (#6841), in order, each after its original. */
const duplicates: { copy: ConnectionRow; afterId: string | null }[] = [];
/** Whether the `connections` region changed since it was last sent. */
let connectionsChanged = false;

/** Folders saved by `save_folder` (#6842: collapse / expand all), by id. */
const savedFolders = new Map<string, ConnectionFolder>();
/** Same-parent `move_folder` calls (#6842: sort by name), in order. */
const folderMoves: { folderId: string; parentId: string | null; index: number | null }[] = [];
/** Saved edits of listed connections (#7230: starring), by id. */
const savedConnections = new Map<string, ConnectionRow>();
/** The order `reorder_connections` last set (#6842), or `null`. */
let connectionOrder: string[] | null = null;

/** Fold `save_folder` and `move_folder` into the folders, like the backend. */
function withFolderEdits(folders: ConnectionFolder[]): ConnectionFolder[] {
  let out = folders.map((f) => savedFolders.get(f.id) ?? f);
  for (const { folderId, parentId, index } of folderMoves) {
    out = placeFolder(out, folderId, { parentId, index });
  }
  return out;
}

/** Fold `reorder_connections` into the connections: listed first, the rest after. */
function withConnectionOrder(connections: ConnectionRow[]): ConnectionRow[] {
  if (!connectionOrder) return connections;
  const rank = new Map(connectionOrder.map((id, i) => [id, i]));
  const unlisted = connectionOrder.length;
  return connections
    .map((c, i) => ({ c, key: rank.get(c.id) ?? unlisted + i }))
    .sort((a, b) => a.key - b.key)
    .map(({ c }) => c);
}

/** `connections` with the duplicates placed like the backend places them. */
function withDuplicates(connections: ConnectionRow[]): ConnectionRow[] {
  const out = [...connections];
  for (const { copy, afterId } of duplicates) {
    const at = afterId === null ? -1 : out.findIndex((c) => c.id === afterId);
    if (at === -1) out.push(copy);
    else out.splice(at + 1, 0, copy);
  }
  return out;
}

/** Like the backend's `duplicate_connection`: the copy follows its original in its folder. */
function duplicateConnection(args: Args, populated: boolean): unknown {
  const copy = args?.connection as ConnectionRow;
  const view = regionView("connections", populated) as { connections?: ConnectionRow[] };
  const original = view.connections?.find((c) => c.id === args?.originalId);
  const afterId = original && original.folderId === copy.folderId ? original.id : null;
  duplicates.push({ copy, afterId });
  connectionsChanged = true;
  const secrets = window.__VISUAL_SCENARIO__?.duplicateSecrets ?? "copied";
  return { id: copy.id, secrets };
}

function regionView(region: string, populated: boolean): unknown {
  const wire = connectionsWire.loadConnectionsAndFolders;
  if (region === "settings") return settingsFor(window.__VISUAL_SCENARIO__ ?? {});
  if (region === "connections") {
    if (!populated) return {};
    const scenario = window.__VISUAL_SCENARIO__ ?? {};
    const extra = [
      ...(scenario.storedSecrets ? STORED_SECRET_ROWS : []),
      ...(scenario.choiceHelp ? CHOICE_HELP_ROWS : []),
      ...(scenario.iconStyles ? ICON_STYLE_ROWS : []),
      ...(scenario.extraConnections ?? []),
      ...(scenario.editorPickers ? EDITOR_PICKER_ROWS : []),
    ];
    return {
      folders: withFolderEdits([
        ...wire.folders,
        ...(scenario.iconStyles ? ICON_STYLE_FOLDERS : []),
        ...(scenario.extraFolders ?? []),
      ] as ConnectionFolder[]),
      connections: withConnectionOrder(
        withDuplicates([...wire.connections, LONG_CONNECTION, ...extra] as ConnectionRow[])
      ).map((c) => savedConnections.get(c.id) ?? c),
    };
  }
  if (region === "agents") {
    if (!populated && !window.__VISUAL_SCENARIO__?.agentsOnly) return {};
    if (window.__VISUAL_SCENARIO__?.agentsView) return window.__VISUAL_SCENARIO__.agentsView;
    const labAgent = window.__VISUAL_SCENARIO__?.labAgent;
    if (labAgent) {
      return {
        ...AGENTS_VIEW,
        agents: AGENTS_VIEW.agents.map((a) => (a.id === "agent-lab" ? { ...a, ...labAgent } : a)),
      };
    }
    if (window.__VISUAL_SCENARIO__?.agentAddresses) {
      return {
        ...AGENTS_VIEW,
        agents: AGENTS_VIEW.agents.map((a) =>
          a.id === "agent-lab" ? { ...a, capabilities: { hostAddresses: true } } : a
        ),
      };
    }
    const agentSessions = window.__VISUAL_SCENARIO__?.agentSessions;
    // Connections saved on the agents go along with their sessions (#10132).
    const definitions = window.__VISUAL_SCENARIO__?.agentDefinitions ?? AGENTS_VIEW.definitions;
    if (agentSessions && window.__VISUAL_SCENARIO__?.agentSessionsExpanded) {
      return {
        ...AGENTS_VIEW,
        agents: AGENTS_VIEW.agents.map((a) =>
          agentSessions[a.id] ? { ...a, isExpanded: true } : a
        ),
        sessions: agentSessions,
        definitions,
      };
    }
    if (agentSessions) return { ...AGENTS_VIEW, sessions: agentSessions, definitions };
    const agentReconnecting = window.__VISUAL_SCENARIO__?.agentReconnecting;
    if (agentReconnecting) {
      return {
        ...AGENTS_VIEW,
        agents: AGENTS_VIEW.agents.map((a) =>
          agentReconnecting.includes(a.id)
            ? { ...a, connectionState: "reconnecting", isExpanded: true }
            : a
        ),
      };
    }
    const agentErrors = window.__VISUAL_SCENARIO__?.agentErrors;
    if (agentErrors) {
      return {
        ...AGENTS_VIEW,
        agents: AGENTS_VIEW.agents.map((a) =>
          agentErrors[a.id]
            ? {
                ...a,
                connectionState: "disconnected",
                lastError: agentErrors[a.id],
                isExpanded: !!window.__VISUAL_SCENARIO__?.agentErrorsExpanded?.includes(a.id),
              }
            : a
        ),
      };
    }
    if (window.__VISUAL_SCENARIO__?.unverifiedAgent) {
      return {
        ...AGENTS_VIEW,
        agents: AGENTS_VIEW.agents.map((a) =>
          a.id === "agent-lab" ? { ...a, unverifiedInstall: true } : a
        ),
      };
    }
    if (window.__VISUAL_SCENARIO__?.oldAgent) {
      const old = { connectionTypes: [], maxSessions: 4 };
      return {
        ...AGENTS_VIEW,
        agents: AGENTS_VIEW.agents.map((a) =>
          a.id === "agent-lab" ? { ...a, capabilities: old } : a
        ),
      };
    }
    if (window.__VISUAL_SCENARIO__?.outdatedAgent) {
      const outdated = { connectionTypes: [], maxSessions: 4, agentVersion: "0.0.9" };
      return {
        ...AGENTS_VIEW,
        agents: AGENTS_VIEW.agents.map((a) =>
          a.id === "agent-lab" ? { ...a, capabilities: outdated } : a
        ),
      };
    }
    if (window.__VISUAL_SCENARIO__?.agentFilterTree) return AGENT_FILTER_TREE_VIEW;
    if (window.__VISUAL_SCENARIO__?.agentSerialDefinition) {
      return { ...AGENTS_VIEW, definitions: { "agent-lab": [AGENT_SERIAL_DEFINITION] } };
    }
    const agentDefinitions = window.__VISUAL_SCENARIO__?.agentDefinitions;
    if (agentDefinitions) {
      return {
        ...AGENTS_VIEW,
        agents: AGENTS_VIEW.agents.map((a) =>
          agentDefinitions[a.id]
            ? {
                ...a,
                isExpanded: true,
                ...(window.__VISUAL_SCENARIO__?.agentConnectionTypes
                  ? { capabilities: AGENT_TYPE_CAPABILITIES }
                  : {}),
              }
            : a
        ),
        definitions: agentDefinitions,
      };
    }
    return window.__VISUAL_SCENARIO__?.iconStyles ? ICON_STYLE_AGENTS_VIEW : AGENTS_VIEW;
  }
  const { serviceData } = window.__VISUAL_SCENARIO__ ?? {};
  if (serviceData && region === "tunnels") return serviceData.tunnels;
  if (serviceData && region === "services") return serviceData.services;
  if (region === "services") {
    if (!populated) return {};
    const states = EMBEDDED_SERVER_STATES.map((state) => [state.serverId, state] as const);
    return { servers: EMBEDDED_SERVERS, states: Object.fromEntries(states) };
  }
  if (region === "tunnels") return populated ? TUNNELS_VIEW : {};
  const fileBrowserView = window.__VISUAL_SCENARIO__?.fileBrowserView;
  if (region.startsWith("file-browser@") && fileBrowserView) return fileBrowserView;
  if (region.startsWith("file-browser@") && window.__VISUAL_SCENARIO__?.fileListing) {
    const pane = { path: "/", entries: [], loading: false, error: null };
    return {
      mode: "local",
      // A spec's own listing (`answers.local_list_dir`, #6439) is shown too.
      local: {
        ...pane,
        path: window.__VISUAL_SCENARIO__?.fileBrowserPath ?? "/home/visual",
        entries: window.__VISUAL_SCENARIO__?.answers?.local_list_dir ?? LOCAL_ENTRIES,
      },
      session: pane,
      clipboard: null,
    };
  }
  const transfers = transfersRegion.queue ?? window.__VISUAL_SCENARIO__?.transfers;
  if (transfers && region === "transfers") return { queue: transfers, minimized: false };
  if (region === "system-monitors") {
    if (systemMonitors.view) return systemMonitors.view;
    if (window.__VISUAL_SCENARIO__?.statusBarBusy) return BUSY_MONITORS_VIEW;
    return window.__VISUAL_SCENARIO__?.monitoring ? MONITORS_VIEW : {};
  }
  return {};
}

let version = 0;
/** Hanging `create_connection` calls of the connect-overlay scenario, by connect id. */
const pendingConnects = new Map<string, () => void>();
/** Terminal sessions created so far (each `create_connection` makes one). */
let terminalSessions = 0;

/**
 * The `session-lifecycle` region a spec sets through `__visual.setSessions`
 * (#7931): the backend folds every drop, reconnect, exit and take-over into it,
 * so a spec shows a terminal end state by pushing the record the backend would.
 * Until a spec sets it, the region is empty, as before.
 */
const sessionLifecycle = {
  channels: [] as { onmessage?: (frame: unknown) => void }[],
  sessions: {} as Record<string, unknown>,
};

/** Replace the `session-lifecycle` region's records and push it to the page. */
export function setSessions(sessions: Record<string, unknown>): void {
  sessionLifecycle.sessions = sessions;
  const frame = {
    kind: "snapshot" as const,
    region: "session-lifecycle",
    version: ++version,
    view: { sessions },
  };
  for (const channel of sessionLifecycle.channels) channel.onmessage?.(frame);
}

/**
 * The `system-monitors` region a spec sets through `__visual.setMonitors`
 * (#8334): the monitor states (stale, reconnecting, offline, a failed start…)
 * are what the backend folds into this region, so a spec shows one by pushing
 * the view the backend would. Until a spec sets it, the scenario's view stands.
 */
const systemMonitors = {
  channels: [] as { onmessage?: (frame: unknown) => void }[],
  view: null as unknown,
};

/** Replace the `system-monitors` region's view and push it to the page. */
export function setMonitors(view: unknown): void {
  systemMonitors.view = view;
  const frame = {
    kind: "snapshot" as const,
    region: "system-monitors",
    version: ++version,
    view,
  };
  for (const channel of systemMonitors.channels) channel.onmessage?.(frame);
}

/**
 * The `transfers` region a spec sets through `__visual.setTransfers` (#9176):
 * rows whose session id is only known once the page has opened it (the file
 * browser's lost-link line names the waiting transfers of its own session).
 * Until a spec sets it, the scenario's `transfers` stand.
 */
const transfersRegion = {
  channels: [] as { onmessage?: (frame: unknown) => void }[],
  queue: null as Record<string, unknown> | null,
};

/** Replace the `transfers` region's rows, by transfer id, and push them to the page. */
export function setTransfers(queue: Record<string, unknown>): void {
  transfersRegion.queue = queue;
  const frame = {
    kind: "snapshot" as const,
    region: "transfers",
    version: ++version,
    view: { queue, minimized: false },
  };
  for (const channel of transfersRegion.channels) channel.onmessage?.(frame);
}

/** Runs recorded while the page is open. */
const recordedRuns: unknown[] = [];

interface MockWorkflowRun {
  runId: string;
  completed: number;
  [key: string]: unknown;
}

/**
 * The `workflow-run` region: which automations run, on which terminal, at which
 * step. Enough of the real store that a run shows on its row and its tab.
 */
const workflowRuns = {
  region: "",
  runs: [] as MockWorkflowRun[],
  output: null as unknown,
  channels: [] as { onmessage?: (frame: unknown) => void }[],
};

function workflowRunFrame(frameVersion: number) {
  const { region, runs, output } = workflowRuns;
  return {
    kind: "snapshot" as const,
    region,
    version: frameVersion,
    view: { run: runs[runs.length - 1] ?? null, runs: [...runs], output },
  };
}

/**
 * The agent status the page folded (#7128): the `agent-state-change` handler
 * dispatches `agent.status`, and the mock folds it into the agents region as
 * the backend's store does, so a spec that emits the event sees the row, the
 * status-bar chip and the Connections badge follow.
 */
const agentStatus = {
  channels: [] as { onmessage?: (frame: unknown) => void }[],
  folds: new Map<string, { state: string; error?: string }>(),
};

function foldAgents(view: unknown): unknown {
  if (agentStatus.folds.size === 0 || !view || typeof view !== "object") return view;
  const { agents } = view as { agents?: Record<string, unknown>[] };
  if (!agents) return view;
  return {
    ...view,
    agents: agents.map((agent) => {
      const fold = agentStatus.folds.get(String(agent.id));
      if (!fold) return agent;
      const lastError =
        fold.state === "disconnected"
          ? (fold.error ?? agent.lastError)
          : fold.state === "reconnecting"
            ? agent.lastError
            : undefined;
      return { ...agent, connectionState: fold.state, lastError };
    }),
  };
}

function subscribeWorkflowRuns(region: string, channel: unknown, frameVersion: number) {
  workflowRuns.region = region;
  if (channel) workflowRuns.channels.push(channel as { onmessage?: (frame: unknown) => void });
  return workflowRunFrame(frameVersion);
}

function pushWorkflowRuns(frame: unknown): void {
  for (const channel of workflowRuns.channels) channel.onmessage?.(frame);
}

function foldWorkflowRuns(kind: string, payload: Record<string, unknown>): void {
  const runId = String(payload.runId ?? "");
  if (kind === "workflow.runStarted") {
    workflowRuns.runs.push({ ...payload, runId, completed: 0 });
    if (!payload.preserveOutput) workflowRuns.output = null;
  } else if (kind === "workflow.stepAdvanced") {
    workflowRuns.runs = workflowRuns.runs.map((run) =>
      run.runId === runId ? { ...run, completed: Number(payload.completed ?? 0) } : run
    );
  } else if (kind === "workflow.outputOpened") {
    workflowRuns.output = { ...payload, status: "running", error: null };
  } else if (kind === "workflow.dismissOutput") {
    workflowRuns.output = null;
  } else if (kind in SETTLED_STATUS) {
    settleWorkflowRun(runId, SETTLED_STATUS[kind], payload.error);
  }
}

/** The status a settling intent stamps on the output panel its run owns. */
const SETTLED_STATUS: Record<string, string> = {
  "workflow.runCompleted": "completed",
  "workflow.runCancelled": "cancelled",
  "workflow.runFailed": "failed",
};

/**
 * Settle run `runId` as the backend's store does (#8584): drop it and stamp its
 * end on the output panel it owns, so a finished program's panel leaves
 * "Running". A run no longer in flight leaves the panel as it is.
 */
function settleWorkflowRun(runId: string, status: string, error: unknown): void {
  const before = workflowRuns.runs.length;
  workflowRuns.runs = workflowRuns.runs.filter((run) => run.runId !== runId);
  if (workflowRuns.runs.length === before) return;
  const output = workflowRuns.output as { runId?: string | null } | null;
  if (!output || (output.runId && output.runId !== runId)) return;
  workflowRuns.output = {
    ...output,
    status,
    error: status === "failed" ? (error ?? null) : null,
  };
}

/** Like the backend: only the requests the page does not have yet. */
function activitySince(activity: unknown, since: number): unknown {
  if (!activity) return null;
  const { entries, ...rest } = activity as { entries: { seq: number }[] };
  return { ...rest, entries: entries.filter((entry) => entry.seq > since) };
}

/** The sessions logging their output, by id, with their transcript (#8816, #8817). */
const sessionLogs = new Map<string, string>();

/** Like the backend: the transcript a session's log is written to. */
/** Named after the tab like the backend (#10232): spaces become `_`. */
function sessionLogPath(name: unknown): string {
  const base = (typeof name === "string" && name.trim()) || "Local Shell";
  const safe = base.trim().replace(/[\\/:*?"<>|\s]/g, "_");
  return `/Users/me/Library/Logs/termiHub/sessions/${safe}-20261225-12000${sessionLogs.size}.log`;
}

/** Answer one IPC command. Unknown commands resolve to `null` and are recorded. */
export function handleCommand(cmd: string, args: Args): unknown {
  const scenario = window.__VISUAL_SCENARIO__ ?? {};
  const populated = scenario.populated ?? true;
  const wire = connectionsWire.loadConnectionsAndFolders;
  const intentKind = (args?.intent as { kind?: string } | undefined)?.kind;
  (window.__VISUAL_INVOKED__ ??= []).push(intentKind ? `${cmd}:${intentKind}` : cmd);
  // The backend stamps the last-check time on every check (#8575).
  if (cmd === "check_for_updates") stampLastCheck();
  const byPath = scenario.answersByPath?.[cmd];
  const path = typeof args?.path === "string" ? args.path : undefined;
  if (byPath && path !== undefined && path in byPath) return byPath[path];
  if (scenario.answers && cmd in scenario.answers) return scenario.answers[cmd];
  // A rescan (the WSL picker's Refresh, also run when its form opens, #9505)
  // re-detects nothing here: it answers the types the scenario booted with.
  if (cmd === "rescan_connection_type") return handleCommand("get_connection_types", {});
  // mockIPC awaits this, so a throw rejects the command.
  if (scenario.rejects && cmd in scenario.rejects) throw scenario.rejects[cmd];
  if (cmd === "save_connection" && scenario.rejectSaves) {
    const name = (args?.connection as { name?: string } | undefined)?.name ?? "";
    if (name in scenario.rejectSaves) throw scenario.rejectSaves[name];
  }
  if (scenario.pending?.includes(cmd)) return new Promise(() => {});

  switch (cmd) {
    // ── projection substrate ──
    case "projection_subscribe": {
      const region = String(args?.region ?? "");
      if (region.startsWith("workflow-run@")) {
        return subscribeWorkflowRuns(region, args?.channel, ++version);
      }
      if (region === "agents" && args?.channel) {
        agentStatus.channels.push(args.channel as { onmessage?: (frame: unknown) => void });
      }
      if (region === "settings" && args?.channel) {
        settingsRegion.channels.push(args.channel as { onmessage?: (frame: unknown) => void });
      }
      if (region === "system-monitors" && args?.channel) {
        systemMonitors.channels.push(args.channel as { onmessage?: (frame: unknown) => void });
      }
      if (region === "transfers" && args?.channel) {
        transfersRegion.channels.push(args.channel as { onmessage?: (frame: unknown) => void });
      }
      if (isBroadcastRegion(region)) {
        return {
          kind: "snapshot",
          region,
          version: ++version,
          view: subscribeBroadcast(args?.channel),
        };
      }
      if (region === "session-lifecycle") {
        if (args?.channel) {
          sessionLifecycle.channels.push(args.channel as { onmessage?: (frame: unknown) => void });
        }
        return {
          kind: "snapshot",
          region,
          version: ++version,
          view: { sessions: sessionLifecycle.sessions },
        };
      }
      const view = regionView(region, populated);
      return {
        kind: "snapshot",
        region,
        version: ++version,
        view: region === "agents" ? foldAgents(view) : view,
      };
    }
    case "projection_resync":
      // A persist's catch-up adopts the region the mock folded it into (#6841).
      if (args?.region === "connections" && connectionsChanged) {
        connectionsChanged = false;
        return {
          kind: "snapshot",
          region: "connections",
          version: ++version,
          view: regionView("connections", populated),
        };
      }
      return null;
    case "duplicate_connection":
      return duplicateConnection(args, populated);
    case "save_connection": {
      // An edit of a listed connection lands in the region, like the backend's
      // fold (#7230: starring from a row). Anything else stays unhandled.
      const saved = args?.connection as ConnectionRow | undefined;
      const view = regionView("connections", populated) as { connections?: ConnectionRow[] };
      if (saved && view.connections?.some((c) => c.id === saved.id)) {
        savedConnections.set(saved.id, saved);
        connectionsChanged = true;
        return saved.id;
      }
      (window.__VISUAL_UNHANDLED__ ??= []).push(cmd);
      return null;
    }
    case "save_folder": {
      const folder = args?.folder as ConnectionFolder;
      savedFolders.set(folder.id, folder);
      connectionsChanged = true;
      return null;
    }
    case "move_folder": {
      const folderId = String(args?.folderId);
      const parentId = (args?.parentId as string | null) ?? null;
      folderMoves.push({ folderId, parentId, index: (args?.index as number | null) ?? null });
      connectionsChanged = true;
      return folderId;
    }
    case "reorder_connections":
      connectionOrder = [...((args?.connectionIds as string[]) ?? [])];
      connectionsChanged = true;
      return null;
    case "projection_unsubscribe":
      return null;
    case "intent_dispatch": {
      const intent = (args?.intent ?? {}) as { intentId?: string };
      // The connect-overlay scenario keeps the client's optimistic
      // session-lifecycle folds (connect → connecting, connectFailed → failed)
      // by acknowledging them with a version that never arrives, so the tab
      // shows the real overlay without a backend region (#5068).
      // A spec sets `__VISUAL_HOLD_CONNECT__ = false` before opening a tab whose
      // connect should fail, so its overlay leaves Connecting for the failure.
      if (
        scenario.connectOverlay &&
        intentKind?.startsWith("session.") &&
        window.__VISUAL_HOLD_CONNECT__ !== false
      ) {
        return {
          intentId: intent.intentId ?? "",
          status: "accepted",
          produced: [{ region: "session-lifecycle", version: 1_000_000 + version++ }],
        };
      }
      if (intentKind?.startsWith("broadcast.")) {
        const { payload, clientId } = args?.intent as {
          payload?: Record<string, unknown>;
          clientId?: string;
        };
        foldBroadcast(intentKind, payload ?? {});
        const frameVersion = ++version;
        const broadcastRegion = `broadcast@${clientId ?? ""}`;
        pushBroadcast(broadcastRegion, frameVersion);
        return {
          intentId: intent.intentId ?? "",
          status: "applied",
          produced: [{ region: broadcastRegion, version: frameVersion }],
        };
      }
      if (intentKind === "agent.status") {
        const { payload } = args?.intent as {
          payload?: { id?: string; state?: string; error?: string };
        };
        agentStatus.folds.set(String(payload?.id), {
          state: String(payload?.state),
          ...(payload?.error ? { error: payload.error } : {}),
        });
        const frame = {
          kind: "snapshot" as const,
          region: "agents",
          version: ++version,
          view: foldAgents(regionView("agents", populated)),
        };
        setTimeout(() => {
          for (const channel of agentStatus.channels) channel.onmessage?.(frame);
        });
        return {
          intentId: intent.intentId ?? "",
          status: "applied",
          produced: [{ region: "agents", version: frame.version }],
        };
      }
      if (intentKind?.startsWith("workflow.")) {
        const { payload } = args?.intent as { payload?: Record<string, unknown> };
        foldWorkflowRuns(intentKind, payload ?? {});
        const frame = workflowRunFrame(++version);
        // After the acknowledgement, as the backend's channel delivers it.
        setTimeout(() => pushWorkflowRuns(frame));
        return {
          intentId: intent.intentId ?? "",
          status: "applied",
          produced: [{ region: frame.region, version: frame.version }],
        };
      }
      return { intentId: intent.intentId ?? "", status: "applied", produced: [] };
    }

    // ── app / window ──
    // ── session logging (#8816, #8817) ──
    case "session_logging_start": {
      if (scenario.sessionLogStartError) throw new Error(scenario.sessionLogStartError);
      const sid = String(args?.sessionId);
      if (!sessionLogs.has(sid)) sessionLogs.set(sid, sessionLogPath(args?.name));
      return sessionLogs.get(sid);
    }
    case "session_logging_stop": {
      const sid = String(args?.sessionId);
      const path = sessionLogs.get(sid) ?? null;
      sessionLogs.delete(sid);
      return path;
    }
    case "session_logging_status": {
      const path = sessionLogs.get(String(args?.sessionId));
      if (!path) return null;
      const writeError = scenario.sessionLogWriteError;
      return writeError ? { path, timestamps: true, writeError } : { path, timestamps: true };
    }
    case "get_settings":
      return settingsFor(scenario);
    case "get_app_info":
      return { version: "0.1.0", gitHash: "visual", isDev: true, buildBranch: "develop" };
    case "get_app_mode":
      return scenario.portable
        ? { isPortable: true, dataDir: "E:\\termiHub\\data" }
        : { isPortable: false, dataDir: null };
    case "get_config_dir":
      return "/Users/you/Library/Application Support/com.termihub.app";
    case "list_config_files":
      // A slice of the backend's one data file list (#9837).
      return [
        { name: "connections.json", label: "Connections", present: true },
        { name: "named_credentials.json", label: "Shared credentials", present: true },
        { name: "credentials.enc", label: "Saved passwords (encrypted)", present: true },
        { name: "settings.json", label: "Settings", present: true },
        { name: "workspaces.json", label: "Workspaces", present: false },
        { name: "automations.json", label: "Automations", present: true },
        { name: "schedules.json", label: "Schedules", present: false },
        { name: "tunnels.json", label: "Tunnels", present: false },
        { name: "embedded_servers.json", label: "Embedded servers", present: false },
        { name: "ssh_known_hosts.json", label: "Trusted SSH host keys", present: true },
      ];
    case "list_network_interfaces":
      return (
        scenario.networkInterfaces ?? [
          { name: "Loopback", addr: "127.0.0.1" },
          { name: "All interfaces", addr: "0.0.0.0" },
          { name: "en0", addr: "192.168.1.20" },
        ]
      );
    // Object-shaped `list_*` replies, answered empty: the default `[]` left
    // their fields undefined, and the agent-sessions refresh raised a failure
    // toast over the screenshot (#10048).
    case "list_agent_connections":
      return { connections: [], folders: [] };
    case "list_agent_host_sessions":
      return { supported: true, sessions: [] };
    case "list_agent_serial_ports":
      return { supported: true, ports: [] };
    // A spec answers `{ supported: false, containers: [] }` for an agent too
    // old to list containers (#10271).
    case "list_agent_docker_containers":
      return { supported: true, containers: [] };
    case "list_processes":
      return { processes: [], rankedBy: "cpu", limit: 50, queryApplied: true, cpuIsAverage: false };
    case "list_agent_addresses":
      return {
        supported: true,
        addresses: [
          { name: "eth0", addr: "192.168.20.14" },
          { name: "wlan0", addr: "10.4.0.22" },
        ],
      };
    case "get_service_events":
      return scenario.serviceEvents?.[String(args?.serviceId)] ?? [];
    case "get_embedded_server_activity":
      return activitySince(scenario.serverActivity, Number(args?.sinceSeq ?? 0));
    case "list_windows":
      return scenario.windows ?? [{ label: "main", tabCount: 0 }];
    case "list_session_owners":
      return {};
    case "get_shell_integration_status":
      return {
        registered: false,
        exePathMatches: true,
        stale: false,
        portable: false,
        detectedFileManagers: [],
      };
    // get_restore_safety_notice / get_kept_restore_safety_copy: no restore to undo
    // unless a scenario answers one (#6811, #7895).
    case "get_restore_safety_notice":
    case "get_kept_restore_safety_copy":
    case "get_crash_report_notice":
    case "take_pending_spawn":
    case "get_active_workspace":
    case "get_cli_workspace":
    case "load_last_session":
    case "get_default_shell":
      return null;
    // Every session-history call answers the (empty) history list (#7058).
    case "get_session_history":
    case "record_session":
    case "set_history_entry_pinned":
    case "mark_history_entry_promoted":
    case "remove_history_entry":
    case "clear_session_history":
    case "get_agent_crash_notices":
    case "folder_paste_take_interrupted":
    case "get_recovery_warnings":
    case "list_restored_off":
    case "list_confirmed_local_commands":
    case "interpreters_among":
      return [];
    case "list_plugins":
      return scenario.installedPlugins ? INSTALLED_PLUGINS : [];
    case "get_plugin_host_platform":
      return scenario.installedPlugins ? HOST_PLATFORM : null;
    case "fetch_plugin_index":
      return EMPTY_PLUGIN_INDEX;
    case "list_named_credentials":
      return scenario.editorPickers ? NAMED_CREDENTIALS : [];
    case "validate_ssh_key":
      return scenario.editorPickers ? SSH_KEY_VALID : null;
    // A spec sets `rejects.list_available_shells` for a failed detection (#10269).
    case "list_available_shells":
      return ["bash", "zsh"];
    // No WSL in the browser; a spec sets `answers.list_wsl_distributions` to a
    // listed or an `unreadable` listing (#8845, #10269).
    case "list_wsl_distributions":
      return { state: "noneInstalled" };
    case "vscode_available":
      return false;
    case "restore_resolve_mode":
      return "never";
    case "check_for_updates":
      return {
        available: false,
        latestVersion: "0.1.0",
        releaseUrl: "",
        releaseNotes: "",
        isSecurity: false,
        channel: "stable",
        outcome: "upToDate",
      };
    case "get_os_auth_info": {
      // The full wire shape: Backup & restore names the method in its refusal
      // (#7183), so a missing `methodLabel` crashed the Settings panel.
      const info: OsAuthInfo = {
        exportReauth: { available: false, methodLabel: "Windows Hello", reason: null },
        biometricUnlock: {
          supported: false,
          enabled: false,
          methodLabel: "Windows Hello",
          reason: null,
          protection: null,
          osEnforcedAvailable: false,
        },
      };
      return info;
    }

    // ── data the sidebars list ──
    case "detect_agent_arch":
      if (scenario.agentSetupDetectHold) return new Promise(() => {});
      return {
        arch: "aarch64",
        os: "Linux",
        archSuffix: "linux-arm64",
        downloadBaseUrl:
          "https://github.com/armaxri/termiHub/releases/download/v0.1.0/termihub-agent-",
        downloadUrl:
          "https://github.com/armaxri/termiHub/releases/download/v0.1.0/termihub-agent-linux-arm64",
        buildBranch: null,
        branchBuildsAllowed: false,
        devChannel: null,
      };
    case "setup_remote_agent":
      // The setup then streams `agent-setup-progress` events (#6647).
      return { sessionId: "visual-agent-setup" };
    case "network_http_monitor_list":
      return populated ? HTTP_MONITORS : [];
    // The Monitors folders (#9935): none unless a scenario answers them.
    case "network_http_monitor_folders":
      return [];
    case "network_http_monitor_save_folders":
    case "network_http_monitor_delete_folder":
    case "network_http_monitor_move_to_folder":
      return null;
    case "load_connections_and_folders":
      return populated ? wire : { connections: [], folders: [], agents: [], externalErrors: [] };
    case "get_connection_types":
      if (scenario.builtinTypes) return BUILTIN_CONNECTION_TYPES;
      if (scenario.storedSecrets) return STORED_SECRET_TYPES;
      if (scenario.choiceHelp) return CHOICE_HELP_TYPES;
      if (scenario.statusBarBusy) {
        return [{ ...STORED_SECRET_TYPES[0], capabilities: { ...CAPABILITIES, monitoring: true } }];
      }
      if (scenario.sshType || scenario.editorPickers) return STORED_SECRET_TYPES.slice(0, 1);
      return scenario.fileListing ? [LOCAL_BROWSABLE_TYPE] : [];
    case "list_stored_connection_secrets":
      return (
        STORED_CONNECTION_SECRETS[String(args?.connectionId ?? "")] ?? {
          password: false,
          keyPassphrase: false,
        }
      );
    case "list_stored_field_secret_keys":
      return STORED_SECRET_KEYS[String(args?.connectionId ?? "")] ?? { fields: [], hops: [] };
    case "get_workspaces":
      return populated ? WORKSPACES : [];
    // The Workspaces list's folders (#9419): none unless a scenario answers some.
    case "list_workspace_folders":
      return [];
    case "save_workspace_folders":
    case "delete_workspace_folder":
    case "move_workspaces_to_folder":
      return null;
    case "load_workspace": {
      const id = String(args?.workspaceId ?? "");
      if (id === IMPORTED_WORKSPACE.id && (scenario.importConfirmations || scenario.importHeld))
        return IMPORTED_WORKSPACE;
      const summary = WORKSPACES.find((ws) => ws.id === id);
      return summary ? { id, name: summary.name, tabGroups: [] } : null;
    }
    case "list_automations":
      return scenario.automationData?.automations ?? (populated ? AUTOMATIONS : []);
    case "import_automation":
    case "save_automation": {
      // Stored, so that a switch or an edit stays on the screen.
      const saved = args?.automation as { id: string };
      const data = (scenario.automationData ??= {});
      const list = (data.automations ?? (populated ? AUTOMATIONS : [])) as { id: string }[];
      data.automations = list.some((a) => a.id === saved.id)
        ? list.map((a) => (a.id === saved.id ? saved : a))
        : [...list, saved];
      return saved;
    }
    case "reorder_automations": {
      // The user's order (#7906): the named ones first, the rest after.
      const ids = (args?.automationIds as string[]) ?? [];
      const data = (scenario.automationData ??= {});
      const list = (data.automations ?? (populated ? AUTOMATIONS : [])) as { id: string }[];
      data.automations = [
        ...ids.flatMap((id) => list.filter((a) => a.id === id)),
        ...list.filter((a) => !ids.includes(a.id)),
      ];
      return null;
    }
    case "list_automation_folders":
      return scenario.automationData?.folders ?? [];
    case "save_automation_folders": {
      // The folders of the Automations list (#7907): the whole list is stored.
      (scenario.automationData ??= {}).folders = (args?.folders as unknown[]) ?? [];
      return null;
    }
    case "move_automations_to_folder": {
      const ids = (args?.automationIds as string[]) ?? [];
      const folderId = (args?.folderId as string | null) ?? undefined;
      const data = (scenario.automationData ??= {});
      const list = (data.automations ?? (populated ? AUTOMATIONS : [])) as { id: string }[];
      data.automations = list.map((a) => (ids.includes(a.id) ? { ...a, folderId } : a));
      return null;
    }
    case "delete_automation_folder":
      return null;
    case "reorder_workspaces":
    case "reorder_schedules":
      return null;
    case "list_automation_runs":
      return [
        ...recordedRuns,
        ...(scenario.automationData?.runs ?? (populated ? AUTOMATION_RUNS : [])),
      ];
    case "record_automation_run":
      // Newest first, like the real store; a run never wipes the others.
      recordedRuns.unshift(args?.run);
      return handleCommand("list_automation_runs", {});
    case "check_local_process":
      return {
        status: "ask",
        path: `/usr/bin/${String(args?.program ?? "")}`,
        reason: `"${String(args?.program ?? "")}" is not an allowed program.`,
        remember: "program",
        imported: [],
        interpreter: false,
        ...scenario.localProcess,
      };
    case "list_schedules":
      return (
        scenario.automationData?.schedules ??
        (populated ? SCHEDULES : { paused: false, schedules: [] })
      );
    case "preview_schedule_next_run": {
      // Close enough for a picture: the next such time, day rules left out.
      const rule = args?.rule as { kind: string; everyMinutes?: number; time?: string };
      const next = new Date();
      if (rule.kind === "interval") {
        if (!rule.everyMinutes) return null;
        next.setMinutes(next.getMinutes() + rule.everyMinutes);
      } else {
        const [hours, minutes] = (rule.time ?? "").split(":").map(Number);
        if (Number.isNaN(hours) || minutes === undefined) return null;
        next.setHours(hours, minutes, 0, 0);
        if (next <= new Date()) next.setDate(next.getDate() + 1);
      }
      return next.toISOString();
    }
    case "save_schedule":
      return {
        ...(args?.schedule as object),
        enabled: false,
        running: false,
        createdAt: STAMP,
        updatedAt: STAMP,
      };
    case "get_credential_store_status":
      return scenario.credentialStore ?? { mode: "none", status: "unavailable" };
    case "unlock_credential_store":
      // No master password matches, so the unlock dialog shows its error line.
      // Rejects with the backend's typed shape (#9322), not a bare `Error`.
      throw WRONG_MASTER_PASSWORD_UNLOCK_ERROR;

    // ── fire-and-forget ──
    case "record_frontend_log":
    case "clear_last_session":
    case "save_settings":
    case "report_window_tab_count":
    case "register_schedule_window":
      return null;

    case "get_home_dir":
      return "/home/visual";
    case "get_logs":
      return window.__VISUAL_LOGS__ ?? [];
    case "get_log_file_path":
      return "/home/visual/.local/share/termihub/termihub.log";
    case "redact_diagnostic_text":
      return String(args?.text ?? "")
        .split("/home/visual")
        .join("~");
    case "local_list_dir":
      if (scenario.editorPickers && String(args?.path ?? "").endsWith("/.ssh")) {
        return SSH_DIR_ENTRIES;
      }
      return scenario.fileListing ? LOCAL_ENTRIES : [];
    case "local_stat": {
      // A file dropped from the OS (#6621): newer and larger than the listed copy.
      const path = String(args?.path ?? "");
      if (!scenario.fileListing || !path.startsWith("/tmp/drop/")) return null;
      return {
        name: path.slice("/tmp/drop/".length),
        path,
        isDirectory: false,
        size: 2048,
        modified: "2026-11-15T09:30:00Z",
        permissions: null,
      };
    }
    case "session_monitoring_set_interval":
      (window.__VISUAL_MONITOR_INTERVALS__ ??= []).push(`${args?.sessionId}:${args?.intervalMs}`);
      return null;
    case "cancel_connecting": {
      const connectId = String(args?.connectId ?? "");
      (window.__VISUAL_CANCELLED_CONNECTS__ ??= []).push(connectId);
      const cancel = pendingConnects.get(connectId);
      pendingConnects.delete(connectId);
      cancel?.();
      return cancel !== undefined;
    }
    case "test_connection": {
      if (!scenario.builtinTypes) return null;
      const host = (args?.settings as { host?: string } | undefined)?.host;
      // A serial port another program holds, or one the OS will not open
      // (#9107), in the backend's words.
      const serialPort = (args?.settings as { port?: unknown } | undefined)?.port;
      if (serialPort === TEST_SERIAL_PORTS.busy) {
        return Promise.reject({
          code: "busy",
          message: `Failed to open serial port “${serialPort}”: Device or resource busy`,
        });
      }
      if (serialPort === TEST_SERIAL_PORTS.denied) {
        return Promise.reject({
          code: "permission_denied",
          message: `Failed to open serial port “${serialPort}”: Permission denied`,
        });
      }
      // A jump host that rejects the sign-in (#8889): the backend's
      // `spawn_failed` with the hop named in the message and in
      // `details.jumpHost`, never the target's `auth_failed` (#10057).
      const hops = (args?.settings as { proxyJump?: unknown } | undefined)?.proxyJump;
      const hopList = Array.isArray(hops) ? (hops as { host?: string; port?: unknown }[]) : [];
      const rejecting = hopList.findIndex((h) => h?.host === TEST_HOSTS.hopRejects);
      if (rejecting >= 0) {
        const hopPort = Number(hopList[rejecting].port ?? 22) || 22;
        return Promise.reject({
          code: "spawn_failed",
          message: `Jump host hop ${rejecting + 1} (${TEST_HOSTS.hopRejects}:${hopPort}): Authentication failed`,
          details: {
            jumpHost: {
              hop: rejecting,
              host: TEST_HOSTS.hopRejects,
              port: hopPort,
              authRejected: true,
            },
          },
        });
      }
      if (host === TEST_HOSTS.authFailed) {
        return Promise.reject({ code: "auth_failed", message: "Authentication failed" });
      }
      if (host === TEST_HOSTS.hostKeyRejected) {
        return Promise.reject({
          code: "host_key_untrusted",
          message: `You rejected the host key of ${host}:22, so the connection was not made`,
        });
      }
      if (host === TEST_HOSTS.notFound) {
        return Promise.reject({
          code: "dns",
          message: `${host}:22: failed to lookup address information: nodename nor servname provided, or not known`,
        });
      }
      if (host === TEST_HOSTS.refused) {
        // The tested connection's own port (Telnet 23, VNC 5900, RDP 3389).
        const port = Number((args?.settings as { port?: unknown } | undefined)?.port ?? 23) || 23;
        return Promise.reject({
          code: "refused",
          message: `${TEST_HOSTS.refused}:${port}: Connection refused (os error 61)`,
        });
      }
      if (host === TEST_HOSTS.held) {
        // Pending until `cancel_connecting` names it, as a cancelled test does.
        const connectId = String(args?.connectId ?? "");
        return new Promise((_resolve, reject) => {
          pendingConnects.set(connectId, () =>
            reject({ code: "cancelled", message: "Connection cancelled" })
          );
        });
      }
      return null;
    }
    case "create_connection": {
      if (scenario.connectOverlay) {
        const host = (args?.settings as { host?: string } | undefined)?.host;
        if (host === "fail.example") {
          return Promise.reject({
            code: "connection_failed",
            message: "Permission denied (publickey,password).",
          });
        }
        if (host === "rejected.example") {
          // A rejected sign-in: the typed `auth_failed` code (#6485).
          return Promise.reject({
            code: "auth_failed",
            message: "Permission denied (password).",
          });
        }
        if (host === "refused.example") {
          // A closed port: the typed `refused` code (#5183).
          return Promise.reject({
            code: "refused",
            message: "refused.example:2222: Connection refused (os error 61)",
          });
        }
        if (host === "badkey.example") {
          // A key file that does not exist: the typed `key_missing` (#7900).
          return Promise.reject({
            code: "key_missing",
            message: "SSH key file not found: ~/.ssh/id_work",
          });
        }
        if (host === "nokey.example") {
          // A blank key path and no default key file (#7899, #7900).
          return Promise.reject({
            code: "key_missing",
            message:
              "No SSH key found: the Key path is empty, and none of ~/.ssh/id_rsa, ~/.ssh/id_ecdsa and ~/.ssh/id_ed25519 exists. Choose your private key in Key path.",
          });
        }
        if (host === "oldkey.example") {
          // A key in a format termiHub cannot load: the typed `key_unusable`
          // (#6589).
          return Promise.reject({
            code: "key_unusable",
            message:
              "Failed to load key ~/.ssh/id_old: the key is encrypted with DES-EDE3-CBC, which is not supported.",
          });
        }
        if (host === "untrusted.example") {
          // The user rejected the host key in the trust prompt (#5185).
          return Promise.reject({
            code: "host_key_untrusted",
            message: `You rejected the host key of ${host}:22, so the connection was not made`,
          });
        }
        if (host === "revoked.example") {
          // known_hosts marks the key `@revoked` (#7818), with the refused
          // key in `details` (#7859).
          return Promise.reject({
            code: "host_key_revoked",
            message: `The host key of ${host}:22 is marked as revoked in known_hosts`,
            details: {
              refusedHostKey: {
                keyType: "ssh-ed25519",
                fingerprint: "SHA256:q3Vb0rWn2l9cE5d0mKz8yX1hJt4uPs7aGf6NiLo2Rk0",
              },
            },
          });
        }
        if (host === "oldswitch.example") {
          // No shared SSH algorithm: the typed `no_common_algorithm` (#6589).
          return Promise.reject({
            code: "no_common_algorithm",
            message:
              'SSH handshake with oldswitch.example:22 failed: No common Kex algorithm - ours: ["curve25519-sha256", "ecdh-sha2-nistp256"], theirs: ["diffie-hellman-group1-sha1"]',
          });
        }
        // Docker attach failures (#6588), as the backend sends them: the
        // backend's own words without the stacked spawn prefixes.
        const container = (args?.settings as { existingContainer?: string } | undefined)
          ?.existingContainer;
        if (container === "missing-web") {
          return Promise.reject({
            code: "not_found",
            message:
              "Container “missing-web” was not found or is not accessible: Docker responded with status code 404: No such container: missing-web",
          });
        }
        const startAsked =
          (args?.settings as { startStoppedContainer?: boolean } | undefined)
            ?.startStoppedContainer === true;
        if (container === "stopped-web" && startAsked) {
          // "Start container and connect" whose start the engine refuses (#6993).
          return Promise.reject({
            code: "not_running",
            message:
              "Could not start container “stopped-web”: driver failed programming external connectivity: Bind for 0.0.0.0:8080 failed: port is already allocated",
          });
        }
        // A Compose service whose containers are all stopped (#9503).
        const composeService = (args?.settings as { composeService?: string } | undefined)
          ?.composeService;
        if (composeService === "shop/web") {
          return Promise.reject({
            code: "not_running",
            message: "Compose service “shop/web” is not running (1 stopped)",
          });
        }
        if (container === "podman-down") {
          return Promise.reject({
            code: "runtime_unavailable",
            message:
              "Selected runtime is Podman but the socket at unix:///run/podman/podman.sock is unreachable: No such file or directory (os error 2)",
          });
        }
        if (container === "stopped-web") {
          return Promise.reject({
            code: "not_running",
            message: "Container “stopped-web” is not running",
          });
        }
        // A Podman container connect that timed out (#8754).
        if (container === "podman-slow") {
          return Promise.reject({ code: "timeout", message: "Connection timed out after 30s" });
        }
        // A new-container image the registry does not have (#8754), in the
        // backend's words.
        const image = (args?.settings as { image?: unknown } | undefined)?.image;
        if (image === "ubuntuu:22.04") {
          return Promise.reject({
            code: "image_unavailable",
            message:
              "Failed to pull image “ubuntuu:22.04”: pull access denied for ubuntuu, repository does not exist or may require 'docker login': denied: requested access to the resource is denied",
          });
        }
        if (container === "docker-down") {
          return Promise.reject({
            code: "runtime_unavailable",
            message:
              "Selected runtime is Docker but the daemon at unix:///var/run/docker.sock is unreachable: error trying to connect: No such file or directory (os error 2)",
          });
        }
        // A WSL distribution that was unregistered or renamed (#6991), in
        // the backend's words.
        const distribution = (args?.settings as { distribution?: unknown } | undefined)
          ?.distribution;
        // A WSL distribution that did not start in time (#8754).
        if (distribution === "Debian-slow") {
          return Promise.reject({ code: "timeout", message: "Connection timed out after 30s" });
        }
        if (distribution === "Ubuntu-22.04") {
          return Promise.reject({
            code: "not_found",
            message: "The WSL distribution “Ubuntu-22.04” is not installed.",
          });
        }
        // A local shell whose custom shell program is missing (#6749), in
        // the backend's words.
        const customShell = (args?.settings as { customShellPath?: unknown } | undefined)
          ?.customShellPath;
        if (customShell === "/opt/missing/mysh") {
          return Promise.reject({
            code: "not_found",
            message: "The shell program /opt/missing/mysh was not found",
          });
        }
        // A missing serial port (#6631), in the backend's words.
        const serialPort = (args?.settings as { port?: unknown } | undefined)?.port;
        // A serial port the OS will not open (#8754).
        if (serialPort === "/dev/ttyS-denied") {
          return Promise.reject({
            code: "permission_denied",
            message: "Failed to open serial port “/dev/ttyS-denied”: Permission denied",
          });
        }
        if (serialPort === "/dev/tty.missing" || serialPort === "/dev/ttyUSB9") {
          return Promise.reject({
            code: "not_found",
            message: `Serial port “${serialPort}” not found`,
          });
        }
        if (host === "timeout.example") {
          return Promise.reject({ code: "timeout", message: "Connection timed out after 30s" });
        }
        // Pending until `cancel_connecting` names its connect id, which
        // rejects it as the backend does for a cancelled connect (#5081).
        const connectId = String(args?.connectId ?? "");
        return new Promise((_resolve, reject) => {
          pendingConnects.set(connectId, () =>
            reject({ code: "cancelled", message: "Connection cancelled" })
          );
        });
      }
      if (!scenario.terminal) return null;
      // The first terminal keeps the well-known id; later ones get their own,
      // so each tab has its own session (#5065).
      terminalSessions += 1;
      return terminalSessions === 1
        ? VISUAL_SESSION_ID
        : `${VISUAL_SESSION_ID}-${terminalSessions}`;
    }
    case "remote_desktop_subscribe_frames":
      return subscribeDesktopFrames(args?.channel);
    case "remote_desktop_request_full_frame":
      sendDesktopFrame(scenario.remoteDesktop);
      return null;
    case "resize_terminal":
      (window.__VISUAL_RESIZES__ ??= []).push({
        sessionId: String(args?.sessionId ?? ""),
        cols: Number(args?.cols),
        rows: Number(args?.rows),
      });
      return null;
    case "plugin:dialog|open":
      if (scenario.pluginJsInstall) return PLUGIN_JS_PACKAGE;
      return scenario.pluginUpdate ? PLUGIN_UPDATE_PACKAGE : (scenario.openFile?.path ?? null);
    case "read_backup_header":
      return scenario.backupHeader ?? null;
    case "preview_import":
      return scenario.jsonImport?.preview ?? null;
    case "import_connections_with_credentials":
      return scenario.jsonImport?.result ?? null;
    case "plugin:fs|read_text_file":
      return Array.from(new TextEncoder().encode(scenario.openFile?.text ?? ""));
    case "preview_plugin":
      // Answered at once, like every other mock: a loading toast dismissed
      // before it mounted is still removed (#4812).
      if (scenario.pluginJsInstall) return PLUGIN_JS_PREVIEW;
      return scenario.pluginUpdate ? PLUGIN_UPDATE_PREVIEW : null;
    case "get_native_plugin_trust":
      // The backend's default state: native plugins off, nothing trusted (#8452).
      return NATIVE_PLUGIN_TRUST;
    case "assess_plugin_trust":
      if (scenario.pluginJsInstall) return PLUGIN_JS_TRUST;
      return scenario.pluginUpdate ? PLUGIN_UPDATE_TRUST : null;
    case "discover_mobaxterm_configs":
      return scenario.mobaxtermImport ? MOBAXTERM_CANDIDATES : [];
    case "preview_mobaxterm_import":
      return scenario.mobaxtermImport ? MOBAXTERM_PREVIEW : null;
    case "discover_putty_sessions":
      // Sessions from another computer arrive as a picked .reg file (#7196).
      return scenario.puttyImport && !scenario.puttyImportMissing ? PUTTY_SESSION_COUNT : 0;
    case "preview_putty_import":
      if (!scenario.puttyImport) return null;
      return scenario.puttyImportMissing ? PUTTY_PREVIEW_MISSING : PUTTY_PREVIEW;
    case "locate_import_key_files":
      return scenario.puttyImportMissing ? PUTTY_LOCATED_KEYS : [];
    case "import_ssh_config_connections":
      return scenario.sshConfigImport ? SSH_CONFIG_CONNECTIONS : [];

    default:
      (window.__VISUAL_UNHANDLED__ ??= []).push(cmd);
      // List-shaped commands get an empty list so their panels render empty
      // instead of crashing on `null.length`.
      return /^list_|_list$|_history$|_runs$/.test(cmd) ? [] : null;
  }
}
