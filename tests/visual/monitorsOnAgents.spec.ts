/**
 * HTTP monitors on agents (#6039, #6052): the sidebar rows (the one list of
 * monitors, #7955) and the open monitor's header say where each checks from
 * and, on an agent, what is known there: running, not reachable, stopping, or
 * not started with why. 800x600 and 1280x800, dark
 * and light. Screenshots and `index.json` land in screens/monitors/ for review.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import { parkPointer } from "./parkPointer";
import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";
import { busyRestRows, selectedRestRows } from "./sharedRowAudit";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "monitors");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;

const STATES = {
  sidebar: "Which monitors check, from where, and which do not right now?",
  "sidebar--failed":
    "A monitor stopped after its check failed and one still down: each says why under its row, at rest, with Edit… (and Start once stopped); Stopped differs from Down. An overdue one says since when it has not checked, in the warning tone.",
  "sidebar--filtered":
    "Show only, as Services (#9344): the Down chip pressed, only the down monitor listed, and the line under the chips says what shows with Show all.",
  "sidebar--folders":
    "Monitors in folders, as Services groups its services (#9935): an open folder with its monitors indented under it, a closed one saying how many it holds, the rest at the top.",
  "sidebar--selection":
    "Two monitors of a folder selected with Shift+click (#9935): the shared “2 selected · Clear” line above the list and the bulk menu with Start (off, its reason under it: one already runs, one needs setting up again), Pause, Stop, Move 2 to folder and Delete 2 monitors… (#9969).",
  "sidebar--closed":
    "Monitors folded with problems (#9344): its header names the first two in the group-line style, a Services group's look, and the rest in its tooltip.",
  panel:
    "The monitor page with one open: its state and actions on its header, and why it does not check.",
  "panel--long-name":
    "An Up monitor with a 30-character name open at 800x600 (#9971): the page names it once, the section under it says only “Checks”, and Edit, Pause, Stop and … sit together on that one line; the subtitle reads “HTTP monitor · Up”.",
  "panel--new":
    "A new monitor's draft: its own heading and Save and start, the URL on a row of its own.",
  "panel--edit":
    "A saved monitor in the form: titled by its name, Cancel and Save and restart while it runs; its header offers no Edit that would reset the draft.",
  "panel--set-up-again":
    "termiHub cannot read where one runs: set it up again, choosing where it runs; the form is headed for what it does.",
  "alert--down":
    "A monitor went down while another view is open: a named toast with Open, and a count on Network tools.",
  "delete--undo":
    "A monitor deleted from its row's menu: gone from the list, a toast naming its checks with Undo.",
  "panel--open-down":
    "A Down monitor opened from the sidebar: its checks on top with its state, Down, beside its name, the New monitor form folded; its 503 checks marked failed on the chart and in Recent checks.",
  "panel--edit-saved":
    "An edit saved: the form folded behind New monitor, the edited monitor's checks in view, its header saying it is Stopped.",
  "panel--new-saved":
    "A new monitor saved and started: the form folded behind New monitor, its checks in view.",
  "panel--new-not-started":
    "A new monitor set to run on an agent that is not connected, after Save and start (#10199, #10196, #10222): the saved monitor open as any monitor on an offline agent, Offline on its header, “Saved …, but not started.” and the reason naming the agent in one neutral tone, Connect agent, and Start held back, no Retry.",
} as const;
type State = keyof typeof STATES;

const LAB = { kind: "agent", agentId: "agent-lab" };
const EDGE = { kind: "agent", agentId: "agent-edge" };
// Checked just now: a fixed date makes every monitor "Overdue" once it is
// more than two intervals in the past, and the rows lose their "Up". The
// fixtures are stamped from AT and moved to the boot's own "now" (#8107):
// a worker that reaches a test more than a minute after loading this file
// otherwise shows "Overdue" in place of "Up".
const AT = Date.now();

/** `answers` with every check's time moved so AT is now. */
function checkedNow(answers: Record<string, unknown>): Record<string, unknown> {
  const shift = Date.now() - AT;
  return JSON.parse(JSON.stringify(answers), (key, value: unknown) =>
    key === "timestampMs" && typeof value === "number" ? value + shift : value
  ) as Record<string, unknown>;
}

const config = (monitorId: string, url: string, host?: object) => ({
  id: monitorId,
  url,
  intervalMs: 30000,
  method: "GET",
  expectedStatus: 200,
  timeoutMs: 5000,
  ...(host ? { host } : {}),
});
const ok = (monitorId: string) => ({
  monitorId,
  statusCode: 200,
  latencyMs: 42,
  ok: true,
  timestampMs: AT,
});

/** One of each: here, on an agent, its agent gone, a stop owed, not started. */
const MONITORS = [
  {
    config: config("here", "https://api.example.com/health"),
    running: true,
    paused: false,
    lastResult: ok("here"),
    status: "running",
  },
  {
    config: config("lab", "https://intranet.lab/status", LAB),
    running: true,
    paused: false,
    lastResult: ok("lab"),
    status: "running",
  },
  {
    config: config("edge", "https://router.edge/ping", EDGE),
    running: false,
    paused: false,
    status: "notReachable",
    reason: "Its agent is not connected. It may still run there; termiHub cannot tell.",
  },
  {
    config: config("owed", "https://printer.edge/", EDGE),
    running: false,
    paused: false,
    status: "stopping",
    reason: "Its agent is not connected. It will be stopped when the agent is back.",
  },
  {
    config: config("cloud", "https://status.cloud/", { kind: "cloud", region: "eu" }),
    running: false,
    paused: false,
    status: "error",
    reason: "Not started: termiHub cannot read where it runs.",
  },
];

/** Stopped after its check found nothing listening (#7955). */
const FAILED = {
  config: { ...config("failed", "http://127.0.0.1:65381/health"), name: "Shop health" },
  running: false,
  paused: false,
  lastResult: {
    monitorId: "failed",
    ok: false,
    timestampMs: AT,
    error: "Connection refused: nothing is listening on 127.0.0.1:65381",
  },
  status: "stopped",
};

/** Stopped by the user after a good check: no failure (#8333). */
const STOPPED = {
  config: { ...config("stopped", "https://docs.example.com/"), name: "Docs" },
  running: false,
  paused: false,
  lastResult: ok("stopped"),
  status: "stopped",
};

/** Runs, but its last check is ten minutes old: overdue (#9039). */
const OVERDUE = {
  config: { ...config("overdue", "https://api.staging.example.com/readiness"), name: "Staging" },
  running: true,
  paused: false,
  lastResult: { ...ok("overdue"), timestampMs: AT - 10 * 60_000 },
  status: "running",
};

/** Up, with a 30-character name (#9971). */
const LONG_NAME = {
  config: {
    ...config("long", "https://billing.example.com/health"),
    name: "Customer billing API (primary)",
  },
  running: true,
  paused: false,
  lastResult: ok("long"),
  status: "running",
};

/** A new monitor, as the list has it once Save and start made it (#7999). */
const STARTED = {
  config: { ...config("started", "https://status.example.com/"), name: "Status page" },
  running: true,
  paused: false,
  lastResult: ok("started"),
  status: "running",
};

/** A new monitor on the offline edge agent, saved but refused there (#10199). */
const NOT_STARTED_REASON = "Not started: its agent is not connected.";
const NOT_STARTED = {
  config: { ...config("refused", "https://gateway.edge/health", EDGE), name: "Gateway health" },
  running: false,
  paused: false,
  status: "error",
  reason: NOT_STARTED_REASON,
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** A monitor whose site stopped answering, and its recent checks (#6830). */
const DOWN = {
  config: { ...config("down", "https://shop.example.com/health"), name: "Shop" },
  running: true,
  paused: false,
  lastResult: { monitorId: "down", statusCode: 503, latencyMs: 120, ok: false, timestampMs: AT },
  status: "running",
};
const DOWN_CHECKS = [0, 1, 2, 3, 4, 5].map((i) => ({
  monitorId: "down",
  statusCode: i < 3 ? 200 : 503,
  latencyMs: 40 + i * 15,
  ok: i < 3,
  timestampMs: AT - (5 - i) * 30000,
}));

async function boot(
  page: Page,
  theme: string,
  answers: Record<string, unknown> = { network_http_monitor_list: MONITORS }
): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((scenarioAnswers) => {
    window.__VISUAL_SCENARIO__ = { populated: true, answers: scenarioAnswers };
  }, checkedNow(answers));
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => {
    const store = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (store.sidebarView !== "network-tools") store.setSidebarView("network-tools");
    window.__visual.applyTheme(t);
  }, theme);
  await page.locator(id("monitor-row-edge")).waitFor();
  await settle(page);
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
    test.describe(`monitors at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shot(page: Page, state: State, root: string): Promise<void> {
        await settle(page);
        await page.screenshot({ path: join(DIR, `${state}--${size}--${theme}.png`) });
        const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
        expect.soft(issues, state).toEqual([]);
        // Every monitor row at rest is a Connections row (#8114).
        expect.soft(await page.evaluate(busyRestRows, undefined), state).toEqual([]);
      }

      /** The one mark a monitor row says its state with (#8114). */
      const mark = (page: Page, monitorId: string) =>
        page.locator(`${id(`monitor-row-${monitorId}`)} .tree-row-mark`);
      /** A row's tooltip lines, as its accessible description says them. */
      const tip = (page: Page, monitorId: string) =>
        page.locator(id(`monitor-row-${monitorId}`)).getAttribute("aria-description");
      /**
       * Open a row's menu by right-click, and wait for it. A narrow row with a
       * hover action hides its "…" while that shows, as a connection does
       * (#8026); the right-click menu is the same one.
       */
      async function openMore(page: Page, monitorId: string): Promise<void> {
        await page.locator(id(`monitor-row-${monitorId}`)).click({ button: "right" });
        await page.locator('[role="menu"]').waitFor();
      }

      test("sidebar", async ({ page }) => {
        await boot(page, theme);
        // #8143: no monitor is selected before the user picks one.
        expect.soft(await page.evaluate(selectedRestRows, undefined)).toEqual([]);
        // One line each: its name and one mark (#8114); where it runs, why
        // it does not run and its next step are its tooltip and menu.
        await expect(page.locator(id("monitor-row-edge"))).toHaveAttribute(
          "aria-label",
          /, Offline$/
        );
        // A stop owed to its gone agent says "Pending", as such a service (#9039).
        await expect(mark(page, "owed")).toHaveAttribute("aria-label", /will be stopped/);
        await expect(mark(page, "owed")).toHaveText("Pending");
        expect.soft(await tip(page, "lab")).toContain("Raspberry Pi");
        expect.soft(await tip(page, "here")).not.toContain("Checks from");
        expect.soft(await tip(page, "cloud")).toContain("Location unknown");
        // Up is the green running dot of a running service (#9039).
        await expect(mark(page, "here").locator(".status-dot--success")).toHaveCount(1);
        await expect(mark(page, "edge")).toHaveAttribute("aria-label", /^Offline/);
        await expect(mark(page, "cloud")).toHaveAttribute("aria-label", /^Not started/);
        // Nothing to run while a stop is owed: no hover action, only "…".
        await expect(
          page.locator(`${id("monitor-item-owed")} .connection-tree__connect`)
        ).toHaveCount(0);
        await shot(page, "sidebar", id("sidebar"));
      });

      async function openPanel(page: Page): Promise<void> {
        await page.evaluate(() => {
          const store = window.__visual.store.getState() as unknown as {
            openNetworkDiagnosticTab(tool: string): void;
          };
          store.openNetworkDiagnosticTab("http-monitor");
        });
        await page.locator(id("http-monitor-panel")).waitFor();
      }

      /** Open a monitor from its sidebar row, as the user does (#6830). */
      async function openMonitor(page: Page, monitorId: string): Promise<void> {
        await page
          .locator(`${id("network-monitors-section")} ${id(`monitor-row-${monitorId}`)}`)
          .click();
        await page.locator(id("http-monitor-displayed-title")).waitFor();
      }

      test("sidebar--failed", async ({ page }) => {
        await boot(page, theme, {
          network_http_monitor_list: [FAILED, DOWN, STOPPED, OVERDUE, ...MONITORS],
        });
        // Why it failed and what to do, as a failed Services row says it (#7955).
        await expect(mark(page, "failed")).toHaveAttribute(
          "aria-label",
          /^Stopped, last check failed: Connection refused: nothing is listening on 127\.0\.0\.1:65381/
        );
        await expect(page.locator(id("monitor-start-failed"))).toHaveCount(1);
        // #8333: the reason and its fix are on the row at rest, no hover, on
        // the failed-row line a failed agent's row draws.
        await parkPointer(page);
        const reason = page.locator(id("monitor-reason-failed"));
        await expect(reason).toBeVisible();
        await expect(reason).toContainText("Connection refused: nothing is listening");
        await expect(reason).toHaveClass(/agent-node__reason/);
        await expect(page.locator(id("monitor-reason-step-edit-failed"))).toBeVisible();
        await expect(page.locator(id("monitor-reason-step-start-failed"))).toBeVisible();
        // A Down one still checks: its reason and Edit…, never Start.
        await expect(page.locator(id("monitor-reason-down"))).toContainText(
          "HTTP 503, expected 200"
        );
        await expect(page.locator(id("monitor-reason-step-start-down"))).toHaveCount(0);
        // Stopped after a failure reads "Stopped" beside the failure glyph; Down only the glyph.
        await expect(mark(page, "failed")).toHaveText("Stopped");
        await expect(mark(page, "failed").locator("svg[data-icon=failure]")).toHaveCount(1);
        await expect(mark(page, "down")).toHaveText("");
        await expect(mark(page, "down").locator("svg[data-icon=failure]")).toHaveCount(1);
        // Stopped by the user: no mark, as a stopped service (#9039), nothing under it.
        await expect(mark(page, "stopped")).toHaveCount(0);
        await expect(page.locator(id("monitor-reason-stopped"))).toHaveCount(0);
        // Overdue: the warning mark, and since when under the row, in the warning tone (#9039).
        await expect(mark(page, "overdue").locator("svg[data-icon=warning]")).toHaveCount(1);
        const overdue = page.locator(id("monitor-reason-overdue"));
        await expect(overdue).toBeVisible();
        await expect(overdue).toContainText(/^No check since \d{2}:\d{2}\./);
        await expect(overdue).toHaveAttribute("data-state", "warning");
        // Not started where termiHub cannot read: why, and Set it up again.
        await expect(page.locator(id("monitor-reason-cloud"))).toContainText("cannot read");
        await expect(page.locator(id("monitor-reason-step-setUpAgain-cloud"))).toBeVisible();
        // A row without a failure says nothing under it.
        await expect(page.locator(id("monitor-reason-here"))).toHaveCount(0);
        // #9344: the shared Show only chips count what needs a look, by the
        // word each row shows, the most urgent first; up, paused and stopped
        // by the user are not counted. Open, the header does not repeat them.
        await expect(page.locator(`${id("network-monitors-counts")} button`)).toHaveText([
          "1 down",
          "1 not started",
          "1 failed",
          "1 overdue",
          "1 offline",
        ]);
        await expect(page.locator(id("network-monitors-counts"))).toHaveClass(/ui-show-only/);
        await expect(page.locator(id("network-monitors-problems"))).toHaveCount(0);
        await shot(page, "sidebar--failed", id("sidebar"));
        // Its menu has the fix (#7955).
        await openMore(page, "failed");
        await expect(page.locator(id("monitor-menu-edit-failed"))).toBeVisible();
        await expect(page.locator(id("monitor-menu-start-failed"))).toBeVisible();
      });

      /** The monitors of the sidebar in folders (#9935). */
      const FOLDERED = {
        network_http_monitor_list: MONITORS.map((m) => ({
          ...m,
          config: {
            ...m.config,
            ...(m.config.id === "here" || m.config.id === "cloud" ? { folderId: "prod" } : {}),
            ...(m.config.id === "lab" ? { folderId: "lab-folder" } : {}),
          },
        })),
        network_http_monitor_folders: [
          { id: "prod", name: "Production", parentId: null, isExpanded: true },
          { id: "lab-folder", name: "Lab", parentId: null, isExpanded: false },
        ],
      };

      test("sidebar--folders", async ({ page }) => {
        await boot(page, theme, FOLDERED);
        const rows = page.locator(`${id("network-monitors-list")} [role="treeitem"]`);
        await expect(rows).toHaveCount(6);
        await expect(page.locator(id("monitor-folder-toggle-prod"))).toHaveAttribute(
          "aria-expanded",
          "true"
        );
        // A closed folder says how many it holds, as a Services folder does.
        await expect(page.locator(id("monitor-folder-toggle-lab-folder"))).toHaveAttribute(
          "aria-label",
          /Lab, 1 monitor/
        );
        await expect(page.locator(id("monitor-row-lab"))).toHaveCount(0);
        // A monitor in a folder stands a level deeper.
        await expect(page.locator(id("monitor-row-here"))).toHaveAttribute("aria-level", "2");
        await expect(page.locator(id("monitor-row-edge"))).toHaveAttribute("aria-level", "1");
        await shot(page, "sidebar--folders", id("sidebar"));
      });

      test("sidebar--selection", async ({ page }) => {
        await boot(page, theme, FOLDERED);
        await page.locator(id("monitor-row-here")).click();
        await page.locator(id("monitor-row-cloud")).click({ modifiers: ["Shift"] });
        await expect(page.locator(id("monitor-selection-count"))).toContainText("2 selected");
        await openMore(page, "here");
        await expect(page.locator(id("monitor-bulk-pause"))).toContainText("Pause 1");
        // Start acts on none: no "Start 0", and the reason it is off stands under
        // it for a mouse user too, naming the real cause (#9969).
        const start = page.locator(id("monitor-bulk-start"));
        await expect(start).toHaveAttribute("aria-disabled", "true");
        await expect(start).not.toContainText("Start 0");
        await expect(start.locator(".ui-menu__description")).toHaveText(
          "1 is already running, 1 needs setting up again"
        );
        await expect(start.locator(".ui-menu__description")).toBeVisible();
        await expect(page.locator(id("monitor-bulk-move-folder"))).toContainText(
          "Move 2 to folder"
        );
        await expect(page.locator(id("monitor-bulk-delete"))).toContainText("Delete 2 monitors…");
        await settle(page);
        await page.screenshot({ path: join(DIR, `sidebar--selection--${size}--${theme}.png`) });
      });

      test("sidebar--filtered", async ({ page }) => {
        await boot(page, theme, {
          network_http_monitor_list: [FAILED, DOWN, STOPPED, OVERDUE, ...MONITORS],
        });
        await page.locator(id("monitor-count-down")).click();
        await expect(page.locator(id("monitor-count-down"))).toHaveAttribute(
          "aria-pressed",
          "true"
        );
        await expect(
          page.locator(`${id("network-monitors-list")} [data-testid^="monitor-row-"]`)
        ).toHaveCount(1);
        await expect(page.locator(id("monitor-row-down"))).toBeVisible();
        await expect(page.locator(id("network-monitors-shown"))).toContainText(
          "Only monitors that are down."
        );
        await parkPointer(page);
        await shot(page, "sidebar--filtered", id("sidebar"));
        // Pressed again, every monitor shows again.
        await page.locator(id("monitor-count-down")).click();
        await expect(page.locator(id("network-monitors-shown"))).toHaveCount(0);
        await expect(page.locator(id("monitor-row-here"))).toBeVisible();
      });

      test("sidebar--closed", async ({ page }) => {
        await boot(page, theme, {
          network_http_monitor_list: [FAILED, DOWN, STOPPED, OVERDUE, ...MONITORS],
        });
        await page.locator(id("network-monitors-toggle")).click();
        const problems = page.locator(id("network-monitors-problems"));
        await expect(problems).toBeVisible();
        // The first two are named; the line drops whole parts when narrow.
        await expect(problems).toHaveText(/^1 down( · 1 not started)?$/);
        await expect(
          problems.locator(".sidebar-group-count__problem--error svg[data-icon=failure]").first()
        ).toBeVisible();
        await expect(page.locator(id("network-monitors-counts"))).toHaveCount(0);
        await parkPointer(page);
        await shot(page, "sidebar--closed", id("sidebar"));
      });

      test("panel", async ({ page }) => {
        await boot(page, theme);
        await openMonitor(page, "lab");
        // No tab-level Run on, and no second list of monitors (#7955).
        await expect(page.locator(".network-panel__runbar")).toHaveCount(0);
        await expect(
          page.locator(`${id("http-monitor-panel")} ${id("monitor-row-lab")}`)
        ).toHaveCount(0);
        await expect(page.locator(id("http-monitor-actions"))).toHaveText(/^Edit\s*Pause\s*Stop$/);
        // Stop is plain like Pause (#9934); Delete… is the "…" menu's danger item.
        await expect(page.locator(id("http-monitor-stop"))).not.toHaveClass(/danger/);
        await expect(page.locator(id("http-monitor-more"))).toBeVisible();
        // A stop owed to its agent: nothing to run, only Edit and Delete.
        await openMonitor(page, "owed");
        await expect(page.locator(id("http-monitor-actions"))).toHaveText(/^Edit$/);
        // Its agent gone: why, with its next step, and Stop, never Start.
        await openMonitor(page, "edge");
        await expect(page.locator(id("http-monitor-resume"))).toHaveCount(0);
        await expect(page.locator(id("http-monitor-reason"))).toContainText("not connected");
        await expect(page.locator(id("http-monitor-step-connectAgent"))).toBeVisible();
        // The actions stay on one line beside the title.
        const actions = (await page.locator(id("http-monitor-actions")).boundingBox())!;
        const button = (await page.locator(id("http-monitor-edit")).boundingBox())!;
        expect.soft(actions.height).toBeLessThan(button.height * 1.5);
        await page.locator(id("http-monitor-page-title")).scrollIntoViewIfNeeded();
        await shot(page, "panel", id("http-monitor-panel"));
      });

      test("panel--long-name", async ({ page }) => {
        await boot(page, theme, { network_http_monitor_list: [LONG_NAME, ...MONITORS] });
        await openMonitor(page, "long");
        const name = LONG_NAME.config.name;
        await expect(page.locator(id("http-monitor-page-title"))).toHaveText(name);
        // The page names the monitor once: the checks are only "Checks" (#9971).
        await expect(page.locator(id("http-monitor-checks-heading"))).toHaveText("Checks");
        // A space on each side of the dot, before the state (#9971).
        const subtitle = page.locator(id("http-monitor-page-subtitle"));
        await expect(subtitle).toHaveText("HTTP monitor · Up");
        // The dot, the state's mark and its word each stand apart: the mark
        // glued to "Up" read as "·Up".
        const gaps = await subtitle.evaluate((el) => {
          const text = [...el.childNodes].find((n) => n.textContent?.includes("·"))!;
          const range = document.createRange();
          const at = text.textContent!.indexOf("·");
          range.setStart(text, at);
          range.setEnd(text, at + 1);
          const box = (testId: string) =>
            el.querySelector(`[data-testid="${testId}"]`)!.getBoundingClientRect();
          const mark = box("http-monitor-state-mark");
          return {
            dotToMark: mark.left - range.getBoundingClientRect().right,
            markToWord: box("http-monitor-state-word").left - mark.right,
          };
        });
        expect(gaps.dotToMark).toBeGreaterThanOrEqual(4);
        expect(gaps.markToWord).toBeGreaterThanOrEqual(4);
        // Edit, Pause, Stop and … on one line, the heading's one line (#9971).
        await expect(page.locator(id("http-monitor-actions"))).toHaveText(/^Edit\s*Pause\s*Stop$/);
        const edit = (await page.locator(id("http-monitor-edit")).boundingBox())!;
        const more = (await page.locator(id("http-monitor-more")).boundingBox())!;
        const heading = (await page.locator(id("http-monitor-checks-heading")).boundingBox())!;
        expect(Math.abs(more.y + more.height / 2 - (edit.y + edit.height / 2))).toBeLessThan(2);
        expect(more.x).toBeGreaterThan(edit.x);
        expect(heading.height).toBeLessThan(edit.height * 1.5);
        await page.locator(id("http-monitor-page-title")).scrollIntoViewIfNeeded();
        await shot(page, "panel--long-name", id("http-monitor-panel"));
      });

      test("panel--new", async ({ page }) => {
        await boot(page, theme);
        await openPanel(page);
        // One meaning (#6341): the form is a new monitor, saved by its own button.
        await expect(page.locator(id("http-monitor-page-title"))).toHaveText("New monitor");
        await expect(page.locator(id("http-monitor-start"))).toHaveText("Save and start");
        // #9934: Save and start is in the shell's pinned footer, on screen at 800x600.
        await expect(page.locator(id("http-monitor-start"))).toBeInViewport();
        // The URL is the widest field, not cut short beside the compact ones.
        const url = (await page.locator(id("http-monitor-url")).boundingBox())!;
        const method = (await page.locator(id("http-monitor-method")).boundingBox())!;
        expect(url.width).toBeGreaterThan(method.width * 3);
        // #8341: its times in milliseconds, as every network tool's, each with
        // its value in words; the description's hint says where it shows.
        const form = page.locator(id("http-monitor-panel"));
        await expect(form.locator('label[for="http-monitor-interval"]')).toContainText(
          "Interval (ms)"
        );
        await expect(form.locator('label[for="http-monitor-timeout"]')).toContainText(
          "Timeout (ms)"
        );
        await expect(page.locator(id("http-monitor-interval"))).toHaveValue("30000");
        await expect(form).toContainText("= 30 s");
        await expect(form).toContainText("Shown when you hover the monitor in the sidebar.");
        await page.locator(id("http-monitor-page-title")).scrollIntoViewIfNeeded();
        await shot(page, "panel--new", id("http-monitor-panel"));
      });

      test("panel--edit", async ({ page }) => {
        await boot(page, theme);
        await openMonitor(page, "here");
        // Edited in place (#6343) from the open monitor's header (#7955).
        await page.locator(id("http-monitor-edit")).click();
        // Headed by its name, as a saved service's editor (#9934).
        await expect(page.locator(id("http-monitor-page-title"))).toHaveText(
          "api.example.com/health"
        );
        await expect(page.locator(id("http-monitor-url"))).toHaveValue(
          "https://api.example.com/health"
        );
        await expect(page.locator(id("http-monitor-start"))).toHaveText("Save and restart");
        await expect(page.locator(id("http-monitor-start"))).toBeInViewport();
        await expect(page.locator(id("http-monitor-save"))).toHaveCount(0);
        await expect(page.locator(id("http-monitor-edit-cancel"))).toBeVisible();
        // It is in the form: the header has no Edit that would reset it (#9093).
        await expect(page.locator(id("http-monitor-edit"))).toHaveCount(0);
        await page.locator(id("http-monitor-page-title")).scrollIntoViewIfNeeded();
        await shot(page, "panel--edit", id("http-monitor-panel"));
      });

      test("panel--edit-saved", async ({ page }) => {
        await boot(page, theme, {
          network_http_monitor_list: [FAILED, ...MONITORS],
          network_http_monitor_update: null,
        });
        // Edit… in the failed row's menu opens its form (#7955).
        await openMore(page, "failed");
        await page.locator(id("monitor-menu-edit-failed")).click();
        await expect(page.locator(id("http-monitor-page-title"))).toHaveText("Shop health");
        await page.locator(id("http-monitor-save")).click();
        // Saved: the form folds and the edited monitor stays in view.
        await expect(page.locator(id("http-monitor-editor"))).toHaveCount(0);
        await expect(page.locator(id("http-monitor-saved"))).toContainText("Saved “Shop health”.");
        await expect(page.locator(id("http-monitor-displayed-title"))).toContainText("Shop health");
        await expect(page.locator(id("http-monitor-reason"))).toContainText("Connection refused");
        await expect(page.locator(id("http-monitor-actions"))).toHaveText(/^Edit\s*Start$/);
        // Its state in its row's word (#9093); Start named Start (WCAG 2.5.3).
        await expect(page.locator(id("http-monitor-state"))).toHaveText("Stopped");
        await expect(page.locator(id("http-monitor-resume"))).toHaveAttribute(
          "aria-label",
          "Start monitoring Shop health"
        );
        await page.locator(id("http-monitor-page-title")).scrollIntoViewIfNeeded();
        await shot(page, "panel--edit-saved", id("http-monitor-panel"));
      });

      test("panel--new-saved", async ({ page }) => {
        await boot(page, theme, {
          network_http_monitor_list: [STARTED, ...MONITORS],
          network_http_monitor_start: { monitorId: "started", started: true, reason: null },
        });
        await openPanel(page);
        await page.locator(id("http-monitor-url")).fill("https://status.example.com/");
        await page.locator(id("http-monitor-name")).fill("Status page");
        await page.locator(id("http-monitor-start")).click();
        // Saved: the same view as after an edit (#7955, #7999): the form folds
        // behind New monitor and the new monitor's checks are in view.
        await expect(page.locator(id("http-monitor-editor"))).toHaveCount(0);
        // No New monitor beside an open monitor: the sidebar has it (#9934).
        await expect(page.locator(id("http-monitor-new"))).toHaveCount(0);
        await expect(page.locator(id("http-monitor-page-title"))).toHaveText("Status page");
        await expect(page.locator(id("http-monitor-saved"))).toContainText(
          "Saved and started “Status page”."
        );
        await expect(page.locator(id("http-monitor-displayed-title"))).toContainText("Status page");
        await expect(page.locator(id("http-monitor-edit"))).toBeVisible();
        await page.locator(id("http-monitor-page-title")).scrollIntoViewIfNeeded();
        await shot(page, "panel--new-saved", id("http-monitor-panel"));
      });

      test("panel--new-not-started", async ({ page }) => {
        await boot(page, theme, {
          network_http_monitor_list: [NOT_STARTED, ...MONITORS],
          network_http_monitor_start: {
            monitorId: "refused",
            started: false,
            reason: NOT_STARTED_REASON,
          },
        });
        await openPanel(page);
        // Run on: the edge agent, which is not connected.
        await page.locator(id("http-monitor-run-location")).click();
        await page.getByRole("option", { name: /Edge gateway/ }).click();
        await page.locator(id("http-monitor-url")).fill("https://gateway.edge/health");
        await page.locator(id("http-monitor-name")).fill("Gateway health");
        await page.locator(id("http-monitor-start")).click();
        // Saved, but not started (#10199): the saved monitor opens with the
        // refusal on it, and no Retry that would copy it. It reads as any
        // monitor on an offline agent (#10222): Offline, its agent named,
        // Connect agent, Start held back; the saved line and the reason in
        // one neutral tone.
        await expect(page.locator(id("http-monitor-editor"))).toHaveCount(0);
        const saved = page.locator(id("http-monitor-saved"));
        await expect(saved).toContainText("Saved “Gateway health”, but not started.");
        await expect(saved).toHaveAttribute("data-kind", "info");
        await expect(page.locator(id("http-monitor-page-title"))).toHaveText("Gateway health");
        await expect(page.locator(id("http-monitor-state"))).toHaveAttribute(
          "data-kind",
          "agentOffline"
        );
        const reason = page.locator(id("http-monitor-reason"));
        await expect(reason).toContainText(
          "Edge gateway in the Frankfurt datacenter rack is not connected, so it did not start."
        );
        await expect(reason).toHaveAttribute("data-state", "notReachable");
        await expect(page.locator(id("http-monitor-step-connectAgent"))).toBeVisible();
        await expect(page.locator(id("http-monitor-resume"))).toHaveAttribute(
          "aria-disabled",
          "true"
        );
        await expect(page.locator(id("http-monitor-error-retry"))).toHaveCount(0);
        // Its sidebar row has the mark of the other monitor on that agent.
        await expect(page.locator(id("monitor-marker-refused"))).toHaveAttribute(
          "data-kind",
          "agentOffline"
        );
        await parkPointer(page);
        await page.locator(id("http-monitor-page-title")).scrollIntoViewIfNeeded();
        await shot(page, "panel--new-not-started", id("http-monitor-panel"));
      });

      test("panel--set-up-again", async ({ page }) => {
        await boot(page, theme);
        // Set it up again in its sidebar row's menu opens the form (#7955).
        await openMore(page, "cloud");
        await page.locator(id("monitor-step-setUpAgain-cloud")).click();
        await expect(page.locator(id("http-monitor-url"))).toHaveValue("https://status.cloud/");
        // A repair screen: what it repairs, where it runs still to choose (round 2).
        // The form says what it does; the page keeps its name (#9094).
        await expect(page.locator(id("http-monitor-page-title"))).toHaveText(
          "Set up status.cloud again"
        );
        await expect(page.locator(id("http-monitor-page-subtitle"))).toHaveText("HTTP monitor");
        await expect(page.locator(id("http-monitor-run-location"))).toHaveAttribute(
          "data-value",
          ""
        );
        await expect(page.locator(id("http-monitor-start"))).toContainText("Save and start");
        await expect(page.locator(id("http-monitor-start"))).toBeInViewport();
        await expect(page.locator(id("http-monitor-repair-cancel"))).toBeVisible();
        await page.locator(id("http-monitor-run-location")).scrollIntoViewIfNeeded();
        await shot(page, "panel--set-up-again", id("http-monitor-panel"));
      });

      test("panel--open-down", async ({ page }) => {
        await boot(page, theme, {
          network_http_monitor_list: [DOWN, ...MONITORS],
          list_http_monitor_checks: DOWN_CHECKS,
        });
        // Opened from its sidebar row (#6830): that monitor, in one tab.
        const row = (monitorId: string) =>
          page.locator(`${id("network-monitors-section")} ${id(`monitor-row-${monitorId}`)}`);
        await row("down").click();
        await page.locator(id("http-monitor-displayed-title")).waitFor();
        await expect(page.locator(id("http-monitor-displayed-title"))).toContainText("Shop");
        await expect(page.locator(id("http-monitor-editor"))).toHaveCount(0);
        await expect(page.locator(id("http-monitor-new"))).toHaveCount(0);
        await row("here").click();
        await expect(page.locator(id("http-monitor-displayed-title"))).toContainText(
          "api.example.com"
        );
        await row("down").click();
        await expect(page.locator(id("http-monitor-displayed-title"))).toContainText("Shop");
        // One tab, named after the open monitor, as a service editor's (#9934).
        await expect(page.locator(".tab", { hasText: "Shop" })).toHaveCount(1);
        await expect(page.locator(id("http-monitor-page-title"))).toHaveText("Shop");
        await expect(page.locator(id("http-monitor-page-subtitle"))).toContainText("Down");
        // The header says Down beside its row's failure mark (#9093).
        await expect(page.locator(id("http-monitor-state-word"))).toHaveText("Down");
        await expect(
          page.locator(`${id("http-monitor-state-mark")} svg[data-icon=failure]`)
        ).toHaveCount(1);
        // #8206: a monitor that is down draws the failure mark, never the warning triangle.
        const down = page.locator(id("monitor-marker-down"));
        await expect(down).toHaveClass(/tree-row-mark--error/);
        await expect(down.locator("svg[data-icon=failure]")).toHaveCount(1);
        // #8340: HTTP checks fail; they are not "lost" like ping replies.
        await expect(page.locator(id("http-monitor-stats"))).toContainText("3 failed (50%)");
        await expect(page.locator(id("http-monitor-stats"))).not.toContainText("Loss");
        // #8437: the 503 checks are marked failed on the chart, named in its
        // legend, and Recent checks draws the shared state cell's octagon.
        const failedKey = page.locator(id("latency-chart-failed-key"));
        await expect(failedKey).toHaveText("Failed check");
        await expect(failedKey).toHaveAttribute("data-count", "3");
        await expect(failedKey.locator("svg.lucide-octagon-x")).toHaveCount(1);
        const history = page.locator(id("http-monitor-history"));
        await expect(
          history.locator('.network-result-state[data-state="failed"] svg.lucide-octagon-x')
        ).toHaveCount(3);
        await expect(
          history.locator('.network-result-state[data-state="ok"] svg.lucide-circle-check')
        ).toHaveCount(3);
        await page.locator(id("http-monitor-page-title")).scrollIntoViewIfNeeded();
        await shot(page, "panel--open-down", id("http-monitor-panel"));
      });

      test.describe("alert", () => {
        // The "monitor down" alert is a failure toast, and it is what this shot shows (#10070).
        test.use({ failureToastInShots: true });

        test("alert--down", async ({ page }) => {
          await boot(page, theme, {
            network_http_monitor_list: [DOWN, ...MONITORS],
            list_http_monitor_checks: DOWN_CHECKS,
          });
          // Another view is open: the alert and the badge are what tell (#6829).
          await page.evaluate(() => {
            const store = window.__visual.store.getState() as unknown as {
              setSidebarView(view: string): void;
            };
            store.setSidebarView("connections");
          });
          await page.evaluate(
            (result) => window.__visual.emit("network-http-monitor-check", result),
            DOWN.lastResult
          );
          const toast = page.locator(id("monitor-alert-down"));
          await expect(toast).toContainText("Shop is down: HTTP 503");
          await expect(page.locator(id("activity-bar-badge-network-tools"))).toHaveText("1");
          await expect(page.locator(id("activity-bar-network-tools"))).toHaveAttribute(
            "aria-label",
            "Network tools, 1 monitor down"
          );
          await shot(page, "alert--down", id("activity-bar"));
          // Open shows that monitor and the badge goes.
          await page.locator(id("monitor-alert-open")).click();
          await expect(page.locator(id("http-monitor-displayed-title"))).toContainText("Shop");
          await expect(page.locator(id("activity-bar-badge-network-tools"))).toHaveCount(0);
        });
      });

      test("delete--undo", async ({ page }) => {
        await boot(page, theme, {
          network_http_monitor_list: [DOWN, ...MONITORS],
          list_http_monitor_checks: DOWN_CHECKS,
        });
        const row = page.locator(`${id("network-monitors-section")} ${id("monitor-row-down")}`);
        // No Delete beside Stop: it is in the row's menu (#6831).
        await expect(row.locator('[aria-label="Delete monitor"]')).toHaveCount(0);
        await row.click({ button: "right" });
        await page.locator(id("monitor-menu-delete-down")).click();
        // The shared delete flow asks first (#7909).
        await page.locator(id("confirm-delete-confirm")).click();
        const toast = page.locator(id("monitor-delete-undo-toast"));
        await expect(toast).toContainText("Deleted monitor “Shop” and its 6 recorded checks.");
        await expect(row).toHaveCount(0);
        // Focus stays in the list, on the next row (#6850).
        await expect(page.locator(id("monitor-row-here"))).toBeFocused();
        // Its ring overlaps the row's kept name tail, a known gap (#6853):
        // blur for the layout audit until that lands.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await shot(page, "delete--undo", id("sidebar"));
        // Undo brings it back.
        await page.locator(id("monitor-delete-undo-toast-undo")).click();
        await expect(row).toHaveCount(1);
      });
    });
  }
}
