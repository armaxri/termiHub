/**
 * A network tool's run history and a past run's details (#8435), at 1280x800,
 * 800x600 and 640x480, dark and light. Each row shows its status as the
 * results tables' state cell (glyph and word), a failed run says why in the
 * tool panel's words instead of "—", a run on a removed agent says so instead
 * of its id, and every row action stays in view at 640 px. The details of a
 * failed run show the panel's failure notice (heading, sentence, next step,
 * raw text behind Details) and the parameters under the form's labels.
 * Screenshots and `index.json` land in screens/network-tool-history/ for review.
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
const DIR = join(SCREENS, "network-tool-history");
const WINDOWS = [
  { width: 1280, height: 800 },
  { width: 800, height: 600 },
  { width: 640, height: 480 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;

const STATES = {
  "history--list":
    "Ping's run history: a completed run, a failed run with its reason, and a canceled run on a removed agent; each with the automation history's outcome mark and its word on line 2, and no row action at rest.",
  "history--hover":
    "The same history with the last run hovered: the shared hover band, and only its Re-run and “…” revealed.",
  "detail--failed":
    "A failed ping's details: Host name not found with Look up the name, the raw text behind Details, and the parameters under the form's labels.",
  "detail--completed":
    "A completed ping's details: when and where it ran, its parameters, its summary and its replies.",
} as const;
type State = keyof typeof STATES;

const BASE = {
  tool: "ping",
  params: { host: "example.com", intervalMs: 1000, count: 4 },
  runLocation: { kind: "thisComputer" },
};
const RUNS = [
  {
    ...BASE,
    id: "run-ok",
    startedAt: "2026-12-24T10:00:00Z",
    endedAt: "2026-12-24T10:00:04Z",
    status: "completed",
    summary: "4/4 received, 0.0% loss, avg 12.6 ms",
    result: {
      columns: ["Seq", "Latency (ms)", "TTL"],
      rows: [
        [1, 12.4, 56],
        [2, 13.1, 56],
        [3, 11.8, 56],
        [4, 13.0, 56],
      ],
      totalRows: 4,
    },
  },
  {
    ...BASE,
    id: "run-failed",
    params: { host: "nope.example.invalid", intervalMs: 1000, count: 4 },
    startedAt: "2026-12-24T10:05:00Z",
    endedAt: "2026-12-24T10:05:01Z",
    status: "error",
    summary: "",
    error: "failed to lookup address information: nodename nor servname provided, or not known",
  },
  {
    ...BASE,
    id: "run-canceled",
    runLocation: { kind: "agent", agentId: "agent-gone" },
    startedAt: "2026-12-24T10:10:00Z",
    endedAt: "2026-12-24T10:10:30Z",
    status: "canceled",
    summary:
      "12/12 received, 0.0% loss, avg 14.2 ms on a very long summary line that must give way",
  },
];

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

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot the app with the recorded runs, open Ping and expand its history. */
async function boot(page: Page, theme: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((runs) => {
    window.__VISUAL_SCENARIO__ = { populated: true, answers: { list_network_tool_runs: runs } };
  }, RUNS);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => {
    const store = window.__visual.store.getState() as unknown as {
      setSidebarView(view: string): void;
      openNetworkDiagnosticTab(tool: string): void;
    };
    store.setSidebarView("network-tools");
    store.openNetworkDiagnosticTab("ping");
    window.__visual.applyTheme(t);
  }, theme);
  await page.locator(id("network-diagnostic-ping")).waitFor();
  await page.locator(id("network-history-toggle")).click();
  await expect(page.locator(id("network-history-row"))).toHaveCount(RUNS.length);
  await page.locator(id("network-history-ping")).scrollIntoViewIfNeeded();
  await settle(page);
}

/** `el` lies inside the window, horizontally and vertically. */
async function expectInViewport(page: Page, selector: string, nth: number): Promise<void> {
  const box = await page.locator(selector).nth(nth).boundingBox();
  const size = page.viewportSize()!;
  expect(box, `${selector} #${nth} is laid out`).not.toBeNull();
  expect(box!.x, `${selector} #${nth} left`).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, `${selector} #${nth} right`).toBeLessThanOrEqual(size.width);
}

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of THEMES) {
    test.describe(`network tool history at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shot(page: Page, state: State, root: string): Promise<void> {
        await settle(page);
        await page.screenshot({ path: join(DIR, `${state}--${size}--${theme}.png`) });
        const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
        expect.soft(issues, state).toEqual([]);
      }

      test("history list", async ({ page }) => {
        await boot(page, theme);
        const rows = page.locator(id("network-history-row"));
        // The automation history's outcome mark before the summary, the word on line 2.
        const icons = rows.locator(".automation-history__outcome-icon");
        await expect(icons.nth(0)).toHaveAttribute("data-tone", "success");
        await expect(icons.nth(1)).toHaveAttribute("data-tone", "error");
        await expect(icons.nth(2)).toHaveAttribute("data-tone", "neutral");
        await expect(rows.locator(".automation-history__outcome")).toHaveText([
          "Completed",
          "Failed",
          "Canceled",
        ]);
        // A failed run says why, in the tool panel's words.
        await expect(rows.nth(1).locator(id("network-history-summary"))).toHaveText(
          "Host name not found"
        );
        // A run on an agent that is gone never shows its id.
        await expect(rows.nth(2)).toContainText("Removed agent");
        await expect(rows.nth(2)).not.toContainText("agent-gone");
        // No row action shows at rest: no View, no ×, only Re-run and "…" on hover.
        await expect(page.locator(id("network-history-view"))).toHaveCount(0);
        await expect(page.locator(id("network-history-remove"))).toHaveCount(0);
        await shot(page, "history--list", ".network-panel");
        // Hovered, the row shows the shared band, and its Re-run and "…" stay in the window.
        for (let i = 0; i < RUNS.length; i++) {
          await rows.nth(i).hover();
          await expect(rows.nth(i).locator(".ui-row-actions")).toHaveCSS("opacity", "1");
          await expectInViewport(page, id("network-history-rerun"), i);
          await expectInViewport(page, '[data-testid^="network-history-more-"]', i);
        }
        await shot(page, "history--hover", ".network-panel");
      });

      test("failed run details", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("network-history-row")).nth(1).click();
        const dialog = page.locator(id("network-run-detail"));
        await expect(dialog).toBeVisible();
        const error = page.locator(id("network-run-detail-error"));
        await expect(error.locator(".network-error__heading")).toHaveText("Host name not found");
        await expect(error.locator("svg.lucide-octagon-x.ui-meaning-tone--failure")).toHaveCount(1);
        await expect(page.locator(id("network-run-detail-error-step"))).toHaveText(
          "Look up the name"
        );
        await expect(page.locator(id("network-run-detail-error-details"))).not.toHaveAttribute(
          "open",
          ""
        );
        await expect(dialog.locator(".network-run-detail__param dt")).toHaveText([
          "Host",
          "Every (ms)",
          "Count",
        ]);
        await expect(page.locator(id("network-run-detail-status"))).toHaveText("Failed");
        await shot(page, "detail--failed", '[data-testid="network-run-detail"]');
      });

      test("completed run details", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("network-history-row")).nth(0).click();
        const dialog = page.locator(id("network-run-detail"));
        await expect(dialog).toBeVisible();
        await expect(page.locator(id("network-run-detail-error"))).toHaveCount(0);
        await expect(page.locator(id("network-run-detail-summary"))).toContainText("4/4 received");
        await expect(
          page.locator(id("network-run-detail-status")).locator("svg.lucide-circle-check")
        ).toHaveCount(1);
        await shot(page, "detail--completed", '[data-testid="network-run-detail"]');
      });
    });
  }
}
