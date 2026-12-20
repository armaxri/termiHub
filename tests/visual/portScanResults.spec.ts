/**
 * Port scan results of a large range scan (#6834): a /24 scan of five ports,
 * 1,270 results with a handful open, at 800x600 and 1280x800, dark and light.
 * By default the range scan lists open ports only, grouped by host with each
 * host's open count; "Show all" lists every result, each state with its tone
 * and icon, and the note explains "filtered". Screenshots and `index.json`
 * land in screens/port-scan-results/ for review.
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
const DIR = join(SCREENS, "port-scan-results");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;
const TASK = "task-1";
const PORTS = [22, 80, 443, 3306, 8080];
const HOSTS = 254;

const STATES = {
  "range--open-only":
    "A finished /24 scan of five ports: by default only the open ports, grouped by host " +
    "with each host's open count, the hidden count and the full summary.",
  "range--all":
    "The same scan after Show all: every result, open, closed and filtered each with its " +
    "own tone and icon, the service names, and the note explaining filtered.",
} as const;
type State = keyof typeof STATES;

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

/** Boot the app, open the port scanner and start a confirmed /24 scan. */
async function startRangeScan(page: Page, theme: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((task) => {
    window.__VISUAL_SCENARIO__ = { populated: true, answers: { network_port_scan: task } };
  }, TASK);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => {
    const store = window.__visual.store.getState() as unknown as {
      setSidebarView(view: string): void;
      openNetworkDiagnosticTab(tool: string): void;
    };
    store.setSidebarView("network-tools");
    store.openNetworkDiagnosticTab("port-scanner");
    window.__visual.applyTheme(t);
  }, theme);
  await page.locator(id("network-diagnostic-port-scanner")).waitFor();
  await page.locator(id("port-scanner-host")).fill("192.168.1.0/24");
  await page.locator(id("port-scanner-ports")).fill(PORTS.join(","));
  await page.locator(id("port-scanner-run")).click();
  // 1,270 probes trip the large-scan warning.
  await page.locator(id("port-scan-warn-confirm")).click();
  await expect(page.locator(id("port-scanner-run"))).toHaveCount(0);
}

/**
 * Stream every result of the /24 scan: a few hosts with open ports, most
 * probes closed, and every fourth host's probes filtered.
 */
async function streamResults(page: Page): Promise<{ open: number; closed: number }> {
  return page.evaluate(
    ({ task, ports, hosts }) => {
      const openOn: Record<number, number[]> = {
        1: [22, 80, 443],
        10: [22, 3306],
        23: [8080],
        42: [22],
        200: [80, 443],
      };
      let open = 0;
      let closed = 0;
      for (let h = 1; h <= hosts; h++) {
        for (const port of ports) {
          const isOpen = openOn[h]?.includes(port) ?? false;
          const state = isOpen ? "open" : h % 4 === 0 ? "filtered" : "closed";
          if (state === "open") open++;
          if (state === "closed") closed++;
          window.__visual.emit("network-scan-result", {
            taskId: task,
            host: `192.168.1.${h}`,
            port,
            state,
            latencyMs: isOpen ? 0.4 + (h % 7) / 10 : state === "closed" ? 0.3 : null,
          });
        }
      }
      return { open, closed };
    },
    { task: TASK, ports: PORTS, hosts: HOSTS }
  );
}

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of THEMES) {
    test.describe(`port scan results at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shot(page: Page, state: State): Promise<void> {
        await settle(page);
        await page.screenshot({ path: join(DIR, `${state}--${size}--${theme}.png`) });
        const issues = await page.evaluate(auditLayout, {
          root: ".network-panel",
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues, state).toEqual([]);
      }

      test("large range scan", async ({ page }) => {
        await startRangeScan(page, theme);
        const { open, closed } = await streamResults(page);
        const total = HOSTS * PORTS.length;
        const filtered = total - open - closed;
        await page.evaluate(
          ({ task, summary }) =>
            window.__visual.emit("network-scan-complete", { taskId: task, summary }),
          {
            task: TASK,
            summary: { total, open, closed, filtered, elapsedMs: 41_200 },
          }
        );
        await expect(page.locator(id("port-scanner-run"))).toBeVisible();

        // Open only by default for a range: just the open ports, grouped by host.
        await expect(page.locator(id("port-scanner-show"))).toContainText("Open only");
        await expect(page.locator("[data-testid^='port-scanner-result-']")).toHaveCount(open);
        await expect(page.locator(id("port-scanner-host-open"))).toHaveCount(5);
        await expect(page.locator(id("port-scanner-hidden"))).toContainText(
          `${(total - open).toLocaleString("en-US")} closed or filtered results hidden`
        );
        await expect(page.locator(id("port-scanner-footer"))).toContainText(
          `${open} open, ${closed} closed, ${filtered} filtered`
        );
        await expect(page.locator(id("port-scanner-result-0"))).toContainText("ssh");
        await shot(page, "range--open-only");

        // Show all: every result, the states told apart, filtered explained.
        await page.locator(id("port-scanner-show-all")).click();
        await expect(page.locator("[data-testid^='port-scanner-result-']")).toHaveCount(total);
        await expect(page.locator(id("port-scanner-note"))).toContainText(
          "Filtered means no answer"
        );
        for (const state of ["open", "closed", "filtered"]) {
          await expect(
            page.locator(`.network-result-state[data-state="${state}"] svg`).first()
          ).toBeVisible();
        }
        await shot(page, "range--all");
      });
    });
  }
}
