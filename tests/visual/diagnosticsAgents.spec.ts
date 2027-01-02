/**
 * #10134: Export diagnostics' agent sections, with one connected agent whose
 * crash reports and log files are both listed, and the agents that are not
 * connected named under "Not included from these agents" with Connect agent.
 * (`helpRoute.spec.ts` captures the same dialog with a failed log listing.)
 * 800x600 and 1280x800, dark and light; where the dialog scrolls, a second
 * shot shows its agent sections.
 *
 * Every value here is made up. Screenshots land in screens/diagnostics-agents/.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { auditLayout } from "./layoutAudit";
import { parkPointer } from "./parkPointer";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "diagnostics-agents");
const id = (testId: string) => `[data-testid="${testId}"]`;

const AGENT = "agent-lab";
const REPORT = "crash-20261224T180211Z-4242.txt";

/** What the export lists: this computer's files, then the lab agent's reports and logs. */
const ANSWERS = {
  preview_diagnostics_bundle: [
    { name: "README.txt", size: 812, description: "What this bundle contains" },
    { name: "system-info.txt", size: 268, description: "App version, build and platform" },
    { name: "logs/termihub.log", size: 48_213, description: "Application log" },
  ],
  list_agent_crash_reports: [
    {
      agentId: AGENT,
      supported: true,
      reports: [
        { name: REPORT, size: 3_412 },
        { name: "crash-20261219T071503Z-977.txt", size: 2_980 },
      ],
    },
  ],
  list_agent_logs: [
    {
      agentId: AGENT,
      supported: true,
      logs: [
        { name: "agent.log", size: 182_304 },
        { name: "session-daemon.log", size: 24_117 },
        { name: "agent.1.log", size: 1_048_576 },
      ],
    },
  ],
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((answers) => {
    window.__VISUAL_SCENARIO__ = { populated: true, answers };
  }, ANSWERS);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  for (const theme of ["dark", "light"]) {
    test.describe(`diagnostics agents at ${size}, ${theme}`, () => {
      test.use({ viewport, timezoneId: "UTC", locale: "en-US" });

      test("Export diagnostics lists a connected agent's reports and logs", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("activity-bar-settings")).click();
        await page.locator(id("settings-menu-export-diagnostics")).click();
        const dialog = page.locator(id("diagnostics-export-dialog"));
        await dialog.waitFor();

        // The connected agent's crash reports, by date, each with View report.
        await expect(page.locator(id("diagnostics-agent-reports"))).toBeVisible();
        await expect(
          page.locator(id(`diagnostics-agent-report-${AGENT}-view-${REPORT}`))
        ).toBeVisible();
        // Its log files, one include checkbox for all of them.
        const logs = page.locator(id("diagnostics-agent-logs"));
        await expect(logs).toContainText("agent log files");
        await expect(logs).toContainText("3 files");
        await expect(page.locator(id(`diagnostics-agent-logs-include-${AGENT}`))).toBeChecked();
        // The agents that are not connected, with Connect agent.
        for (const agent of ["agent-edge", "agent-down"]) {
          await expect(page.locator(id(`diagnostics-agent-not-listed-${agent}`))).toContainText(
            "Not connected"
          );
          await expect(page.locator(id(`diagnostics-agent-connect-${agent}`))).toHaveText(
            "Connect agent"
          );
        }

        await parkPointer(page);
        await settle(page);
        const issues = await page.evaluate(auditLayout, {
          root: id("diagnostics-export-dialog"),
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues, "export-agents").toEqual([]);
        await page.screenshot({ path: join(DIR, `export-agents--${size}--${theme}.png`) });

        // Where the dialog scrolls, its agent sections scrolled into view.
        await dialog.locator(".ui-modal__body").evaluate((body) => {
          body.scrollTop = body.scrollHeight;
        });
        await settle(page);
        await page.screenshot({ path: join(DIR, `export-agents-scrolled--${size}--${theme}.png`) });
      });
    });
  }
}
