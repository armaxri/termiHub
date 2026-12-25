/**
 * The README's screenshots (#7215): a few shots of the real frontend, booted in
 * the visual harness with fixture data only (no real hosts, names, addresses or
 * keys), at one window size, in the dark and the light theme (the README picks
 * one with `<picture>`), so they can be refreshed each release instead of going
 * stale. Each shot is `<name>-<theme>.png`:
 *
 * - `main-window`: the connections sidebar and a split view with two terminals;
 * - `file-transfer`: the dual-pane transfer view with a running upload;
 * - `services`: SSH tunnels and file servers in the Services sidebar;
 * - `command-palette`: the command palette over the workspace.
 *
 * A few short loops are built from real frames as well, each frame one step:
 *
 * - `command-palette-demo`: open the palette, type a query one key at a time
 *   and run the first match;
 * - `automations-demo`: record a command in one terminal, stop on the chip,
 *   save it, and run it on two terminals with "Run on…";
 * - `split-tear-out-demo`: drag a tab onto the right edge of its panel, then
 *   out of the window, where it opens in a window of its own.
 *
 * Their frames are `frames/<name>-<theme>-<nn>.png`, which the script joins
 * into `<name>-<theme>.gif` and then deletes. What the shells print is fixture
 * output emitted as their sessions would. A browser has one window, so the
 * torn-off tab's window is a second page of the same harness holding that
 * tab, and the last frame shows it over the main window, where it was dropped.
 *
 * As part of the visual suite, the shots land in
 * `test-results/screens/readme/` and only check that each surface still
 * renders. `scripts/internal/readme-screenshots.sh` runs this spec with
 * `README_SCREENSHOTS_DIR=docs/images/readme` and then shrinks the PNGs.
 */

import { mkdirSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { boot, id, restPointer, settle, showSidebar, store } from "./captureKit";
import { VISUAL_SESSION_ID } from "./harness/interactionIds";
import type { VisualScenario } from "./harness/mockBackend";
import { SCREENS } from "./surfaces";

/** The app's default window; each shot in dark and in light, for `<picture>`. */
const WINDOW = { width: 1280, height: 800 };
const THEMES = ["dark", "light"] as const;

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const OUT_DIR = (() => {
  const dir = process.env.README_SCREENSHOTS_DIR;
  if (!dir) return join(SCREENS, "readme");
  return isAbsolute(dir) ? dir : join(REPO_ROOT, dir);
})();

/** What the command palette demo types: it narrows the list to one connection. */
const PALETTE_QUERY = "router";

const STAMP = "2026-11-30T09:15:00Z";

/** A tidy home folder and a deployed app, for both panes of the transfer view. */
function listing(dir: string, rows: [string, boolean, number, string][]) {
  return rows.map(([name, isDirectory, size, permissions]) => ({
    name,
    path: `${dir}/${name}`,
    isDirectory,
    size,
    modified: STAMP,
    permissions,
    writable: permissions.includes("w"),
    isSymlink: false,
    symlinkTarget: null,
  }));
}

const LOCAL_DIR = "/home/visual/projects/shop";
const REMOTE_DIR = "/srv/shop";

const LOCAL_ROWS = listing(LOCAL_DIR, [
  ["config", true, 0, "drwxr-xr-x"],
  ["dist", true, 0, "drwxr-xr-x"],
  ["migrations", true, 0, "drwxr-xr-x"],
  ["src", true, 0, "drwxr-xr-x"],
  ["CHANGELOG.md", false, 12_804, "-rw-r--r--"],
  ["README.md", false, 4_211, "-rw-r--r--"],
  ["deploy.sh", false, 2_380, "-rwxr-xr-x"],
  ["docker-compose.yml", false, 1_502, "-rw-r--r--"],
  ["package.json", false, 1_934, "-rw-r--r--"],
  ["release-2026.12.1.tar.gz", false, 48_365_210, "-rw-r--r--"],
]);

const REMOTE_ROWS = listing(REMOTE_DIR, [
  ["backups", true, 0, "drwxr-x---"],
  ["current", true, 0, "drwxr-xr-x"],
  ["logs", true, 0, "drwxr-xr-x"],
  ["releases", true, 0, "drwxr-xr-x"],
  ["shared", true, 0, "drwxrwsr-x"],
  [".env.production", false, 812, "-rw-------"],
  ["app.service", false, 642, "-rw-r--r--"],
  ["healthcheck.sh", false, 1_120, "-rwxr-xr-x"],
  ["nginx.conf", false, 3_904, "-rw-r--r--"],
]);

/** One upload in progress and one finished, in the `transfers` region's shape. */
const TRANSFERS: Record<string, unknown> = {
  "readme-upload": {
    id: "readme-upload",
    sessionId: VISUAL_SESSION_ID,
    direction: "upload",
    name: "release-2026.12.1.tar.gz",
    path: `${REMOTE_DIR}/releases/release-2026.12.1.tar.gz`,
    state: "active",
    transferred: 30_408_704,
    totalBytes: 48_365_210,
    percent: 63,
    speedBytesPerSec: 6_291_456,
    etaSeconds: 3,
    updatedAt: 1_790_000_000_000,
  },
  "readme-download": {
    id: "readme-download",
    sessionId: VISUAL_SESSION_ID,
    direction: "download",
    name: "nginx.conf",
    path: `${REMOTE_DIR}/nginx.conf`,
    state: "completed",
    transferred: 3_904,
    totalBytes: 3_904,
    percent: 100,
    speedBytesPerSec: null,
    etaSeconds: null,
    updatedAt: 1_790_000_000_000,
  },
};

const STATS = { bytesSent: 182_044, bytesReceived: 4_718_592, activeConnections: 2 };

/** Two tunnels and two file servers, most of them running. */
const SERVICES: NonNullable<VisualScenario["serviceData"]> = {
  tunnels: {
    tunnels: [
      {
        id: "readme-db",
        name: "Shop database",
        sshConnectionId: "Work/Build Box",
        tunnelType: {
          type: "local",
          config: { localHost: "127.0.0.1", localPort: 15432, remoteHost: "db", remotePort: 5432 },
        },
        autoStart: true,
        reconnectOnDisconnect: true,
      },
      {
        id: "readme-web",
        name: "Show my web app",
        sshConnectionId: "Work/Build Box",
        tunnelType: {
          type: "remote",
          config: {
            remoteHost: "localhost",
            remotePort: 9000,
            localHost: "localhost",
            localPort: 3000,
          },
        },
        autoStart: false,
        reconnectOnDisconnect: false,
      },
      {
        id: "readme-proxy",
        name: "Browse the office network",
        sshConnectionId: "Work/Build Box",
        tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
        autoStart: false,
        reconnectOnDisconnect: true,
      },
    ],
    states: {
      "readme-db": { tunnelId: "readme-db", status: "connected", stats: STATS },
      "readme-web": { tunnelId: "readme-web", status: "connected", stats: STATS },
      "readme-proxy": { tunnelId: "readme-proxy", status: "disconnected" },
    },
  },
  services: {
    servers: [
      {
        id: "readme-builds",
        name: "Release builds",
        serverType: "http",
        rootDirectory: "/home/visual/projects/shop/dist",
        bindHost: "127.0.0.1",
        port: 8080,
        autoStart: false,
        readOnly: true,
      },
      {
        id: "readme-firmware",
        name: "Switch firmware",
        serverType: "tftp",
        rootDirectory: "/home/visual/firmware",
        bindHost: "127.0.0.1",
        port: 6969,
        autoStart: false,
        readOnly: true,
      },
    ],
    states: {
      "readme-builds": { serverId: "readme-builds", status: "running", stats: STATS },
      "readme-firmware": { serverId: "readme-firmware", status: "stopped" },
    },
  },
};

/** A few folders and connections, so the tree looks like someone's real one. */
const FOLDERS = [
  { id: "Customers", name: "Customers", parentId: null, isExpanded: false },
  { id: "Lab", name: "Lab", parentId: null, isExpanded: true },
];
const CONNECTIONS = [
  {
    id: "readme-web",
    name: "Web frontend",
    folderId: "Work",
    config: { type: "ssh", config: { host: "web.example.com", username: "deploy" } },
    iconColor: "teal",
  },
  {
    id: "readme-db",
    name: "Database",
    folderId: "Work",
    config: { type: "ssh", config: { host: "db.example.com", username: "deploy" } },
    iconColor: "purple",
  },
  {
    id: "readme-serial",
    name: "Router console",
    folderId: "Lab",
    config: { type: "serial", config: { port: "/dev/ttyUSB0", baudRate: 115200 } },
  },
  {
    id: "readme-docker",
    name: "Postgres container",
    folderId: "Lab",
    config: { type: "docker", config: { image: "postgres:16" } },
  },
];

const AGENT_SETTINGS = {
  enableDocker: true,
  enableFileBrowser: true,
  enableMonitoring: true,
  logLevel: "info",
  persistentScrollbackBufferSizeMb: 1,
  startingDirectory: "~",
  verboseTracing: false,
};

function agent(id: string, name: string, connectionState: string, isExpanded = false) {
  return {
    id,
    name,
    config: {
      host: `${id}.example.com`,
      port: 22,
      username: "ops",
      authMethod: "key",
      allowSelfUpdate: false,
      updateStrategy: "immediate",
    },
    agentSettings: AGENT_SETTINGS,
    isExpanded,
    connectionState,
  };
}

function agentShell(id: string, name: string, sessionType = "shell", config = {}) {
  return { id, name, sessionType, config, persistent: true, folderId: null };
}

/** Two remote agents: one connected with its saved sessions, one idle. */
const AGENTS = {
  agents: [
    agent("readme-lab", "Lab Raspberry Pi", "connected", true),
    agent("readme-edge", "Edge gateway", "disconnected"),
  ],
  sessions: {},
  definitions: {
    "readme-lab": [
      agentShell("readme-lab-shell", "Lab shell"),
      agentShell("readme-lab-uart", "Bench board UART", "serial", {
        port: "/dev/ttyUSB0",
        baudRate: "115200",
      }),
    ],
  },
  folders: {},
};

const SCENARIO: VisualScenario = {
  terminal: true,
  agentsView: AGENTS,
  // Nothing scheduled, so the status bar shows no warning.
  automationData: { automations: [], runs: [], schedules: { paused: false, schedules: [] } },
  builtinTypes: true,
  extraFolders: FOLDERS,
  extraConnections: CONNECTIONS,
  serviceData: SERVICES,
  answers: {
    // A release build: no "develop" badge in the status bar.
    get_workspaces: [
      { id: "readme-ws-release", name: "Release day", connectionCount: 4 },
      { id: "readme-ws-lab", name: "Lab bench", connectionCount: 2 },
    ],
    get_app_info: { version: "0.1.0", gitHash: "visual", isDev: false, buildBranch: null },
    local_list_dir: LOCAL_ROWS,
    session_list_files: REMOTE_ROWS,
  },
};

const ESC = "\x1b[";
const PROMPT = `${ESC}1;32mci@build-box${ESC}0m:${ESC}1;34m~/shop${ESC}0m$ `;

/** A deploy and its log, in the left terminal. */
const LEFT_OUTPUT = [
  `${PROMPT}git log --oneline -4`,
  `${ESC}33m3f9c2e1${ESC}0m (${ESC}1;36mHEAD -> main${ESC}0m) feat: show stock on products`,
  `${ESC}33m8b41d07${ESC}0m fix: round prices before tax`,
  `${ESC}33mc02a6f5${ESC}0m docs: describe the release steps`,
  `${ESC}33m71e9b3a${ESC}0m chore: update dependencies`,
  `${PROMPT}./deploy.sh staging`,
  `${ESC}36m==>${ESC}0m Building release 2026.12.1`,
  `    bundle  dist/app.js        412 kB`,
  `    bundle  dist/app.css        38 kB`,
  `${ESC}36m==>${ESC}0m Uploading to staging`,
  `${ESC}36m==>${ESC}0m Running migrations (2 pending)`,
  `    ${ESC}32m✔${ESC}0m 0041_add_stock_column`,
  `    ${ESC}32m✔${ESC}0m 0042_backfill_stock`,
  `${ESC}36m==>${ESC}0m Restarting app.service`,
  `${ESC}1;32mDeployed 2026.12.1 to staging in 41s${ESC}0m`,
  PROMPT,
].join("\r\n");

/** The app's log, followed live, in the right terminal. */
const RIGHT_OUTPUT = [
  `${PROMPT}journalctl -fu app.service`,
  ...[
    ["09:14:58", "INFO ", "32", "listening on 127.0.0.1:3000"],
    ["09:15:02", "INFO ", "32", "GET  /products        200  12ms"],
    ["09:15:03", "INFO ", "32", "GET  /products/42     200   8ms"],
    ["09:15:05", "WARN ", "33", "slow query: stock lookup took 312ms"],
    ["09:15:06", "INFO ", "32", "POST /cart            201  21ms"],
    ["09:15:09", "INFO ", "32", "GET  /checkout        200  15ms"],
    ["09:15:11", "INFO ", "32", "POST /orders          201  48ms"],
    ["09:15:14", "INFO ", "32", "GET  /health          200   1ms"],
  ].map(
    ([time, level, color, text]) =>
      `${ESC}90m${time}${ESC}0m ${ESC}${color}m${level}${ESC}0m ${text}`
  ),
].join("\r\n");

/** Emit `data` as output of terminal session `session`. */
async function emit(page: Page, session: string, data: string): Promise<void> {
  await page.evaluate(
    ([sid, text]) => {
      const bytes = new TextEncoder().encode(text);
      const base64 = btoa(String.fromCharCode(...bytes));
      return window.__visual.emit("terminal-output", { session_id: sid, data: base64 });
    },
    [session, data] as const
  );
}

/** The session id of every terminal tab, in the order they opened. */
function terminalSessions(page: Page): Promise<(string | null)[]> {
  return page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      tabContent: Record<string, { contentType: string; sessionId?: string | null }>;
    };
    return Object.values(state.tabContent)
      .filter((t) => t.contentType === "terminal")
      .map((t) => t.sessionId ?? null);
  });
}

/**
 * Boot with two SSH terminals, each with some output: side by side, or (with
 * `split: false`) as two tabs of one panel.
 */
async function bootWorkspace(
  page: Page,
  theme: string,
  split = true,
  scenario = SCENARIO
): Promise<void> {
  await boot(page, scenario, theme);
  const ssh = { type: "ssh", config: { host: "build.example.com", port: 22, username: "ci" } };
  await page.evaluate(
    ([cfg, inSplit]) => {
      const s = window.__visual.store.getState();
      s.addTab("Build Box", "ssh", cfg, { contentType: "terminal" });
      if (inSplit) s.splitPanel("horizontal");
      s.addTab("Build Box — logs", "ssh", cfg, { contentType: "terminal" });
    },
    [ssh, split] as const
  );
  await expect.poll(async () => (await terminalSessions(page)).filter(Boolean).length).toBe(2);
  const [left, right] = (await terminalSessions(page)) as string[];
  // Let both terminals mount and fit before the output arrives.
  await page.waitForTimeout(800);
  await emit(page, left, LEFT_OUTPUT);
  await emit(page, right, RIGHT_OUTPUT);
  await settle(page);
}

/** Press on the centre of `target` and move a little, so the drag starts. */
async function startDrag(page: Page, target: Locator): Promise<void> {
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2 + 6, { steps: 3 });
}

/** The two staging web servers of the automations demo, with their prompts. */
const WEB_HOSTS = ["web-1", "web-2"] as const;
const webPrompt = (host: string) => `${ESC}1;32mdeploy@${host}${ESC}0m:${ESC}1;34m~/shop${ESC}0m$ `;

/** What the recorded command prints on a staging web server. */
const DEPLOY_COMMAND = "./deploy.sh staging";
const deployOutput = (host: string) =>
  [
    "",
    `${ESC}36m==>${ESC}0m Building release 2026.12.1`,
    `${ESC}36m==>${ESC}0m Restarting app.service on ${host}`,
    `${ESC}1;32mDeployed 2026.12.1 to ${host} in 12s${ESC}0m`,
    webPrompt(host),
  ].join("\r\n");

/**
 * Boot with one SSH terminal on each staging web server, side by side, each at
 * its prompt after a `git pull`. Returns their session ids, left to right.
 */
async function bootWebServers(page: Page, theme: string): Promise<string[]> {
  await boot(page, SCENARIO, theme);
  await page.evaluate((hosts) => {
    const s = window.__visual.store.getState();
    hosts.forEach((host, i) => {
      const cfg = {
        type: "ssh",
        config: { host: `${host}.example.com`, port: 22, username: "deploy" },
      };
      if (i > 0) s.splitPanel("horizontal");
      s.addTab(host, "ssh", cfg, { contentType: "terminal" });
    });
  }, WEB_HOSTS);
  await expect.poll(async () => (await terminalSessions(page)).filter(Boolean).length).toBe(2);
  const sessions = (await terminalSessions(page)) as string[];
  await page.waitForTimeout(800);
  for (const [i, host] of WEB_HOSTS.entries()) {
    await emit(
      page,
      sessions[i],
      [`${webPrompt(host)}git pull`, "Already up to date.", webPrompt(host)].join("\r\n")
    );
  }
  await settle(page);
  return sessions;
}

/** The window a torn-off tab opens in: smaller than the main one. */
const TORN_WINDOW = { width: 800, height: 520 };

/**
 * A page that shows the main window with the torn-off window over it, where
 * the tab was released, so one frame shows both windows of the desktop.
 */
function desktop(main: Buffer, second: Buffer, theme: string): string {
  const url = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;
  const edge = theme === "dark" ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.22)";
  const left = WINDOW.width - TORN_WINDOW.width - 24;
  const top = WINDOW.height - TORN_WINDOW.height - 56;
  return `<!doctype html><html><body style="margin:0;overflow:hidden">
<img src="${url(main)}" style="position:absolute;left:0;top:0;display:block">
<img src="${url(second)}" style="position:absolute;left:${left}px;top:${top}px;display:block;
border:1px solid ${edge};border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.45)">
</body></html>`;
}

/** One frame of a loop: `frames/<name>-<theme>-<nn>.png`, joined into a GIF by the script. */
async function frame(page: Page, name: string, theme: string, index: number): Promise<void> {
  await settle(page);
  await page.waitForTimeout(200);
  const dir = join(OUT_DIR, "frames");
  mkdirSync(dir, { recursive: true });
  const nn = String(index).padStart(2, "0");
  await page.screenshot({ path: join(dir, `${name}-${theme}-${nn}.png`) });
}

async function shoot(page: Page, name: string, theme: string): Promise<void> {
  await restPointer(page);
  await settle(page);
  await page.waitForTimeout(300);
  mkdirSync(OUT_DIR, { recursive: true });
  const path = join(OUT_DIR, `${name}-${theme}.png`);
  await page.screenshot({ path });
  await test.info().attach(`${name} (${theme})`, { path, contentType: "image/png" });
}

for (const theme of THEMES) {
  test.describe(`README screenshots (#7215), ${theme}`, () => {
    // One clock and time zone, so a time the app shows is the same each run.
    test.use({ viewport: WINDOW, deviceScaleFactor: 1, timezoneId: "UTC" });

    test("main window: connections and a split view", async ({ page }) => {
      await bootWorkspace(page, theme);
      await showSidebar(page, "connections");
      await expect(page.locator(id("sidebar"))).toContainText("Build Box");
      await shoot(page, "main-window", theme);
    });

    test("file transfer view with a running upload", async ({ page }) => {
      await bootWorkspace(page, theme, false, { ...SCENARIO, transfers: TRANSFERS });
      const [tabId] = await page.evaluate(() => {
        const state = window.__visual.store.getState() as unknown as {
          tabContent: Record<string, { id: string; contentType: string }>;
        };
        return Object.values(state.tabContent)
          .filter((t) => t.contentType === "terminal")
          .map((t) => t.id);
      });
      await store(page, "openTransferViewTab", {
        remoteTabId: tabId,
        localPath: LOCAL_DIR,
        remotePath: REMOTE_DIR,
      });
      const view = page.locator(id("transfer-view"));
      await view.waitFor();
      await expect(view.getByText("deploy.sh")).toBeVisible();
      await expect(view.getByText("nginx.conf").first()).toBeVisible();
      // One list of transfers (#8806): the docked panel, naming the host once.
      await expect(page.locator(id("transfer-view-transfers"))).toHaveCount(0);
      const panel = page.locator(id("transfer-queue"));
      await expect(panel.getByText("release-2026.12.1.tar.gz")).toBeVisible();
      await expect(panel.locator(id("transfer-queue-host"))).toBeVisible();
      await shoot(page, "file-transfer", theme);
    });

    test("services: tunnels and file servers", async ({ page }) => {
      await bootWorkspace(page, theme);
      await showSidebar(page, "services");
      await page.locator(id("services-sidebar")).waitFor();
      await expect(page.locator(id("services-sidebar"))).toContainText("Shop database");
      await shoot(page, "services", theme);
    });

    test("command palette", async ({ page }) => {
      await bootWorkspace(page, theme);
      await showSidebar(page, "connections");
      await restPointer(page);
      await page.evaluate(() => {
        const state = window.__visual.store.getState() as unknown as {
          setCommandPaletteOpen(open: boolean): void;
        };
        state.setCommandPaletteOpen(true);
      });
      const palette = page.locator(id("command-palette"));
      await palette.waitFor();
      await shoot(page, "command-palette", theme);
    });

    test("automations demo: record a command, save it and run it on two terminals", async ({
      page,
    }) => {
      const demo = "automations-demo";
      // The run history names the time of the last run.
      await page.clock.setFixedTime(STAMP);
      const sessions = await bootWebServers(page, theme);
      await showSidebar(page, "automations");
      await page.locator(id("automation-sidebar")).waitFor();
      let index = 0;

      // Record what is typed in web-1: the toolbar chip says it records.
      await page.locator(".xterm").first().click();
      await expect(async () => {
        if ((await page.locator(id("terminal-view-record")).count()) === 0) {
          await page.locator(id("terminal-view-more-actions")).click();
        }
        await page.locator(id("terminal-view-record")).click({ timeout: 1000 });
        await page.locator(id("terminal-view-active-recording")).waitFor({ timeout: 1000 });
      }).toPass();
      await page.locator(".xterm").first().click();
      await page.keyboard.type(DEPLOY_COMMAND);
      // The shell echoes what was typed.
      await emit(page, sessions[0], DEPLOY_COMMAND);
      await restPointer(page);
      await frame(page, demo, theme, index++);
      await page.keyboard.press("Enter");
      await emit(page, sessions[0], deployOutput(WEB_HOSTS[0]));
      await restPointer(page);
      await frame(page, demo, theme, index++);

      // Stop on the chip: the dialog saves it as a new automation.
      await page.locator(id("terminal-view-active-recording")).click();
      await page.locator(id("recording-save-dialog")).waitFor();
      await page.locator(id("recording-save-name")).fill("Deploy to staging");
      await frame(page, demo, theme, index++);
      await page.locator(id("recording-save-confirm")).click();
      await page.locator(id("recording-save-dialog")).waitFor({ state: "detached" });
      const row = page.locator("[data-testid^=automation-item-]", { hasText: "Deploy to staging" });
      await row.waitFor();
      await restPointer(page);
      await frame(page, demo, theme, index++);

      // Run on… both terminals, after the confirmation.
      await row.click({ button: "right" });
      await page.locator("[data-testid^=automation-menu-run-on-]").click();
      await page.locator(id("run-targets-dialog")).waitFor();
      await page.locator(id("run-targets-target-all")).click();
      await restPointer(page);
      await frame(page, demo, theme, index++);
      await page.locator(id("run-targets-run")).click();
      await page.locator(id("run-targets-confirm-step")).waitFor();
      await restPointer(page);
      await frame(page, demo, theme, index++);
      await page.locator(id("run-targets-run")).click();
      await page.locator(id("run-targets-dialog")).waitFor({ state: "detached" });
      // It types at the recorded speed; once both runs are done, each shell
      // has echoed the command and run it.
      await expect(page.locator(id("automation-sidebar")).getByText("Stop all")).toBeHidden({
        timeout: 30_000,
      });
      for (const [i, host] of WEB_HOSTS.entries()) {
        await emit(page, sessions[i], DEPLOY_COMMAND + deployOutput(host));
      }
      await restPointer(page);
      await frame(page, demo, theme, index++);
    });

    test("split and tear-out demo: drag a tab to the edge, then out of the window", async ({
      page,
      context,
    }) => {
      const demo = "split-tear-out-demo";
      const LOGS = "Build Box — logs";
      await bootWorkspace(page, theme, false);
      await showSidebar(page, "connections");
      await restPointer(page);
      let index = 0;
      await frame(page, demo, theme, index++);

      // Drag the log tab onto the right edge of its panel: the preview shows the split.
      const panes = page.locator('[data-testid^="panel-content-"]');
      const logsTab = page.locator("[role=tab]", { hasText: LOGS });
      await startDrag(page, logsTab);
      const content = (await panes.first().boundingBox())!;
      const edge = page.locator('[data-testid^="panel-drop-edge-"][data-testid$="-right"]');
      await page.mouse.move(content.x + content.width - 30, content.y + content.height / 2, {
        steps: 12,
      });
      await expect(edge).toHaveAttribute("data-drop-over", "true");
      await frame(page, demo, theme, index++);
      await page.mouse.up();
      await expect(panes).toHaveCount(2);
      await restPointer(page);
      await frame(page, demo, theme, index++);

      // Drag it again, past the window's right edge: it is torn off.
      await startDrag(page, logsTab);
      await page.mouse.move(WINDOW.width - 40, WINDOW.height / 2, { steps: 12 });
      await frame(page, demo, theme, index++);
      await page.mouse.move(WINDOW.width + 60, WINDOW.height / 2, { steps: 4 });
      await page.mouse.up();
      await expect(panes).toHaveCount(1);
      await restPointer(page);
      await settle(page);
      const main = await page.screenshot();

      // The new window: the same frontend, holding only the torn-off tab, which
      // keeps its session and so its output.
      const torn = await context.newPage();
      await torn.setViewportSize(TORN_WINDOW);
      await boot(torn, SCENARIO, theme);
      await torn.evaluate((title) => {
        const ssh = {
          type: "ssh",
          config: { host: "build.example.com", port: 22, username: "ci" },
        };
        window.__visual.store.getState().addTab(title, "ssh", ssh, { contentType: "terminal" });
      }, LOGS);
      await expect.poll(async () => (await terminalSessions(torn)).filter(Boolean).length).toBe(1);
      const [session] = (await terminalSessions(torn)) as string[];
      await torn.waitForTimeout(800);
      await emit(torn, session, RIGHT_OUTPUT);
      await restPointer(torn);
      await settle(torn);
      const second = await torn.screenshot();
      await torn.close();

      // Both windows on one desktop: the new one where the tab was released.
      await page.setContent(desktop(main, second, theme));
      await page.locator("img").last().waitFor();
      await frame(page, demo, theme, index++);
    });

    test("command palette demo: type a query and run the first match", async ({ page }) => {
      const demo = "command-palette-demo";
      await bootWorkspace(page, theme);
      await showSidebar(page, "connections");
      await restPointer(page);
      let index = 0;
      await frame(page, demo, theme, index++);
      await page.evaluate(() => {
        const state = window.__visual.store.getState() as unknown as {
          setCommandPaletteOpen(open: boolean): void;
        };
        state.setCommandPaletteOpen(true);
      });
      const palette = page.locator(id("command-palette"));
      await palette.waitFor();
      await frame(page, demo, theme, index++);
      for (const key of PALETTE_QUERY) {
        await page.keyboard.type(key);
        await frame(page, demo, theme, index++);
      }
      await page.keyboard.press("Enter");
      await expect(palette).toBeHidden();
      await frame(page, demo, theme, index++);
    });
  });
}
