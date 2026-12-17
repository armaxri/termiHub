/**
 * HTTP monitors on agents (#6039, #6052): the sidebar rows and the panel's list
 * say where each checks from and, on an agent, what is known there: running,
 * not reachable, stopping, or not started with why. 800x600 and 1280x800, dark
 * and light. Screenshots and `index.json` land in screens/monitors/ for review.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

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
  panel: "The monitor panel: where each runs and why one does not check.",
  "panel--new":
    "A new monitor's draft: its own heading and Save and start, the URL on a row of its own.",
  "panel--edit":
    "A saved monitor in the form: titled by its name, Cancel and Save and restart while it runs.",
  "panel--set-up-again":
    "termiHub cannot read where one runs: set it up again, choosing where it runs.",
  "alert--down":
    "A monitor went down while another view is open: a named toast with Open, and a count on Network tools.",
  "delete--undo":
    "A monitor deleted from its row's menu: gone from the list, a toast naming its checks with Undo.",
  "panel--open-down":
    "A Down monitor opened from the sidebar: its checks on top, the New monitor form folded.",
} as const;
type State = keyof typeof STATES;

const LAB = { kind: "agent", agentId: "agent-lab" };
const EDGE = { kind: "agent", agentId: "agent-edge" };
// Checked just now: a fixed date makes every monitor "Overdue" once it is
// more than two intervals in the past, and the rows lose their "Up".
const AT = Date.now();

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
  }, answers);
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
      }

      test("sidebar", async ({ page }) => {
        await boot(page, theme);
        await expect(page.locator(id("monitor-status-edge"))).toHaveAttribute(
          "aria-label",
          "Agent offline"
        );
        await expect(page.locator(id("monitor-row-owed"))).toContainText("will be stopped");
        // Where it runs, the reason with its next step, nothing to run while stopping.
        await expect(page.locator(id("monitor-machine-lab"))).toContainText("Raspberry Pi");
        // Like a Services row, it names its machine only off this computer (live
        // review 2026-11-28), and one state word.
        await expect(page.locator(id("monitor-machine-here"))).toHaveCount(0);
        await expect(page.locator(id("monitor-machine-cloud"))).toHaveText("Location unknown");
        await expect(page.locator(id("monitor-marker-here"))).toHaveText("Up");
        await expect(page.locator(id("monitor-marker-edge"))).toHaveText("Agent offline");
        await expect(page.locator(id("monitor-marker-cloud"))).toHaveText("Not started");
        await expect(page.locator(id("monitor-step-connectAgent-edge"))).toBeVisible();
        await expect(page.locator(id("monitor-step-setUpAgain-cloud"))).toBeVisible();
        const owedActions = page.locator(
          `${id("monitor-row-owed")} .sidebar-list-item__actions button:not([data-row-menu-button])`
        );
        // Open only: Delete is in the row's menu, not beside Stop (#6831); "…" opens it (#7908).
        await expect(owedActions).toHaveCount(1);
        // The whole reason is there, on as many lines as it needs.
        const reason = page.locator(id("monitor-reason-edge"));
        expect.soft(await reason.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await shot(page, "sidebar", id("sidebar"));
      });

      async function openPanel(page: Page): Promise<void> {
        await page.evaluate(() => {
          const store = window.__visual.store.getState() as unknown as {
            openNetworkDiagnosticTab(tool: string): void;
          };
          store.openNetworkDiagnosticTab("http-monitor");
        });
        await page.locator(".http-monitor-row").first().waitFor();
      }

      test("panel", async ({ page }) => {
        await boot(page, theme);
        await openPanel(page);
        // No tab-level Run on, and no URL error before typing.
        await expect(page.locator(".network-panel__runbar")).toHaveCount(0);
        await expect(page.locator(".network-panel")).not.toContainText("Enter a valid");
        const lab = page.locator(`.http-monitor-row${id("monitor-row-lab")}`);
        await lab.scrollIntoViewIfNeeded();
        await expect(lab).toContainText("on Raspberry Pi in the lab");
        await expect(page.locator(id("monitor-actions-lab"))).toHaveText(
          /Show checks\s*Edit\s*Pause\s*Stop\s*Delete/
        );
        await expect(page.locator(id("monitor-actions-owed"))).toHaveText(
          /^Show checks\s*Edit\s*Delete$/
        );
        await expect(page.locator(id("monitor-resume-edge"))).toHaveCount(0);
        // Every action line stays one line: nothing wraps between two rows.
        for (const monitorId of ["here", "lab", "edge", "owed", "cloud"]) {
          const actions = page.locator(id(`monitor-actions-${monitorId}`));
          const height = (await actions.boundingBox())!.height;
          const button = (await actions.locator("button").first().boundingBox())!.height;
          expect.soft(height, monitorId).toBeLessThan(button * 1.5);
        }
        await expect(page.locator(`.network-panel ${id("monitor-reason-edge")}`)).toContainText(
          "not connected"
        );
        await page.locator(`.network-panel ${id("monitor-reason-cloud")}`).scrollIntoViewIfNeeded();
        await shot(page, "panel", ".network-panel");
      });

      test("panel--new", async ({ page }) => {
        await boot(page, theme);
        await openPanel(page);
        // One meaning (#6341): the form is a new monitor, saved by its own button.
        await expect(page.locator(id("http-monitor-form-title"))).toHaveText("New monitor");
        await expect(page.locator(id("http-monitor-start"))).toHaveText("Save and start");
        // The URL is the widest field, not cut short beside the compact ones.
        const url = (await page.locator(id("http-monitor-url")).boundingBox())!;
        const method = (await page.locator(id("http-monitor-method")).boundingBox())!;
        expect(url.width).toBeGreaterThan(method.width * 3);
        await page.locator(id("http-monitor-title")).scrollIntoViewIfNeeded();
        await shot(page, "panel--new", ".network-panel");
      });

      test("panel--edit", async ({ page }) => {
        await boot(page, theme);
        await openPanel(page);
        // Edited in place (#6343): its settings in the form, its name on top.
        const edit = page.locator(id("monitor-edit-here"));
        await edit.scrollIntoViewIfNeeded();
        await edit.click();
        await expect(page.locator(id("http-monitor-form-title"))).toHaveText(
          "Edit api.example.com/health"
        );
        await expect(page.locator(id("http-monitor-url"))).toHaveValue(
          "https://api.example.com/health"
        );
        await expect(page.locator(id("http-monitor-start"))).toHaveText("Save and restart");
        await expect(page.locator(id("http-monitor-save"))).toHaveCount(0);
        await expect(page.locator(id("http-monitor-edit-cancel"))).toBeVisible();
        await page.locator(id("http-monitor-title")).scrollIntoViewIfNeeded();
        await shot(page, "panel--edit", ".network-panel");
      });

      test("panel--set-up-again", async ({ page }) => {
        await boot(page, theme);
        await openPanel(page);
        const step = page.locator(`.network-panel ${id("monitor-step-setUpAgain-cloud")}`);
        await step.scrollIntoViewIfNeeded();
        await step.click();
        await expect(page.locator(id("http-monitor-url"))).toHaveValue("https://status.cloud/");
        // A repair screen: what it repairs, where it runs still to choose (round 2).
        await expect(page.locator(id("http-monitor-title"))).toHaveText(
          "Set up status.cloud again"
        );
        await expect(page.locator(id("http-monitor-run-location"))).toHaveAttribute(
          "data-value",
          ""
        );
        await expect(page.locator(id("http-monitor-start"))).toContainText("Save and start");
        await expect(page.locator(id("http-monitor-repair-cancel"))).toBeVisible();
        await page.locator(id("http-monitor-run-location")).scrollIntoViewIfNeeded();
        await shot(page, "panel--set-up-again", ".network-panel");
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
        await page.locator(".http-monitor-row").first().waitFor();
        await expect(page.locator(id("http-monitor-displayed-title"))).toContainText("Shop");
        await expect(page.locator(id("http-monitor-editor"))).toHaveCount(0);
        await expect(page.locator(id("http-monitor-new"))).toBeVisible();
        await row("here").click();
        await expect(page.locator(id("http-monitor-displayed-title"))).toContainText(
          "api.example.com"
        );
        await row("down").click();
        await expect(page.locator(id("http-monitor-displayed-title"))).toContainText("Shop");
        await expect(page.locator(".tab", { hasText: "HTTP monitor" })).toHaveCount(1);
        await page.locator(id("http-monitor-title")).scrollIntoViewIfNeeded();
        await shot(page, "panel--open-down", ".network-panel");
      });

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
        await expect(page.locator(id("monitor-open-here"))).toBeFocused();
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
