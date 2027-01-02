/**
 * #6900: the help route, in the rendered app at the minimum window and the
 * usual one, in dark and light:
 *
 * - the gear menu ends with a Help group (Show keyboard shortcuts, Documentation,
 *   Release notes for the installed version, Log viewer, Export diagnostics,
 *   Report a problem, About: #7020);
 * - About shows the first-run product sentence, the build-info block with its
 *   one Copy, Check for updates and the help buttons;
 * - Report a problem shows what it would prefill before anything is opened,
 *   runs Export diagnostics from inside the report, whose dialog previews a
 *   file's redacted text, and comes back with the saved zip named (#7020);
 * - Export diagnostics accounts for every saved agent (#9170): the connected
 *   one's crash reports by date with View report, the agents that are not
 *   connected with Connect agent, and a failed log listing with Retry.
 *
 * Every value here is made up.
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const id = (testId: string) => `[data-testid="${testId}"]`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** A made-up saved diagnostics zip. */
const SAVED_ZIP = "/home/visual/Downloads/termihub-diagnostics-2026-12-08.zip";

/** A made-up, already redacted application log, as the preview command returns it. */
const REDACTED_LOG = [
  "2026-12-08 09:41:02.118 INFO  termihub::ssh connecting [user]@[host] ([ip]):22",
  "2026-12-08 09:41:02.540 WARN  termihub::ssh host key for [host] changed; asking",
  "2026-12-08 09:41:05.003 INFO  termihub::session opened in ~/projects/demo",
  "2026-12-08 09:43:17.920 ERROR termihub::sftp listing ~/projects/demo/build failed: timed out",
].join("\n");

/** What the report-hub scenario answers (#7020). */
const REPORT_HUB_ANSWERS = {
  get_app_info: {
    version: "0.1.0",
    gitHash: "visual",
    isDev: true,
    buildBranch: "develop",
    buildCommitTime: "2026-12-08T09:30:00Z",
  },
  preview_diagnostics_bundle: [
    { name: "README.txt", size: 812, description: "What this bundle contains" },
    { name: "system-info.txt", size: 268, description: "App version, build and platform" },
    { name: "logs/termihub.log", size: 48_213, description: "Application log" },
    { name: "logs/termihub.1.log", size: 5_242_880, description: "Application log" },
  ],
  preview_diagnostics_entry: REDACTED_LOG,
  "plugin:dialog|save": SAVED_ZIP,
  export_diagnostics_bundle: { path: SAVED_ZIP, fileCount: 4 },
};

/** A development build with a real commit time and a long branch name (#10196). */
const ABOUT_BUILD_INFO = {
  version: "0.1.0",
  gitHash: "3f9c2a1b7e",
  isDev: true,
  buildBranch: "dev4/feature/10144-agent-crash-report-viewer-names-agent",
  buildCommitTime: "2026-12-30T17:42:09Z",
};

/**
 * What the agents scenario answers (#9170): the connected lab agent has two
 * crash reports, and listing the agents' log files fails.
 */
const AGENT_EXPORT_SCENARIO = {
  answers: {
    ...REPORT_HUB_ANSWERS,
    list_agent_crash_reports: [
      {
        agentId: "agent-lab",
        supported: true,
        reports: [
          { name: "crash-20261224T180211Z-4242.txt", size: 3_412 },
          { name: "crash-20261219T071503Z-977.txt", size: 2_980 },
        ],
      },
    ],
  },
  rejects: { list_agent_logs: "the agent manager is busy" },
};

async function boot(
  page: Page,
  theme: string,
  answers?: Record<string, unknown>,
  rejects?: Record<string, unknown>
): Promise<void> {
  if (answers) {
    await page.addInitScript(
      ([a, r]) => {
        window.__VISUAL_SCENARIO__ = { populated: true, answers: a, rejects: r };
      },
      [answers, rejects ?? {}] as const
    );
  }
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
}

async function openGearMenu(page: Page): Promise<void> {
  await page.locator(id("activity-bar-settings")).click();
  await page.locator(id("settings-menu-help-label")).waitFor();
  await settle(page);
}

async function audit(page: Page, root: string, name: string): Promise<void> {
  const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
  expect.soft(issues, name).toEqual([]);
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  for (const theme of ["dark", "light"]) {
    test.describe(`help route at ${size}, ${theme}`, () => {
      test.use({ viewport });
      const shot = (name: string) => join(SCREENS, "help-route", `${name}-${size}-${theme}.png`);

      test("the gear menu ends with a Help group", async ({ page }) => {
        await boot(page, theme);
        await openGearMenu(page);
        const menu = page.locator("[role=menu]");
        await expect(menu).toContainText("Help");
        // The harness runs a development build: its notes are the release list.
        await expect(page.locator(id("settings-menu-release-notes"))).toHaveText(/Release notes/);
        await expect(page.locator(id("settings-menu-report-problem"))).toBeVisible();
        // The rows carry the names the palette and Settings ▸ Keyboard use (#8743).
        await expect(page.locator(id("settings-menu-command-palette"))).toContainText(
          "Open command palette…"
        );
        await expect(page.locator(id("settings-menu-shortcuts"))).toContainText(
          "Show keyboard shortcuts"
        );
        // The reporting tools sit together under Help (#7020); the window items
        // (#7187) follow the Help group after a separator and close the menu.
        const ids = await menu
          .locator("[data-testid^='settings-menu-']")
          .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
        expect(ids.slice(ids.indexOf("settings-menu-help-label"))).toEqual([
          "settings-menu-help-label",
          "settings-menu-command-palette",
          "settings-menu-shortcuts",
          "settings-menu-docs",
          "settings-menu-release-notes",
          "settings-menu-log-viewer",
          "settings-menu-crash-reports",
          "settings-menu-export-diagnostics",
          "settings-menu-report-problem",
          "settings-menu-about",
          "settings-menu-new-window",
          "settings-menu-quit",
        ]);
        await page.screenshot({ path: shot("gear-menu") });
        await menu.screenshot({ path: shot("gear-menu-help-group") });
      });

      test("About offers copy, updates and the help buttons", async ({ page }) => {
        await boot(page, theme);
        await openGearMenu(page);
        await page.locator(id("settings-menu-about")).click();
        const about = page.locator(id("about-settings"));
        await about.waitFor();
        await expect(page.locator(id("about-description"))).toHaveText(
          // No types in this mock registry (#8469): the line names none.
          "termiHub keeps your connections to hosts, devices and desktops in one place."
        );
        await expect(page.locator(id("about-copy-build-info"))).toBeVisible();
        await expect(page.locator(id("about-check-updates"))).toBeVisible();
        await expect(page.locator(id("about-help-actions"))).toContainText("Report a problem");
        await settle(page);
        await audit(page, id("overlay-view"), "about");
        await page.locator(id("overlay-view")).screenshot({ path: shot("about") });
      });

      // #10196: a real build date, and a long feature branch, so the block's
      // widest real row renders; the OS row is only ever the platform's name.
      test("About with a real build date", async ({ page }) => {
        await boot(page, theme, { get_app_info: ABOUT_BUILD_INFO });
        await openGearMenu(page);
        await page.locator(id("settings-menu-about")).click();
        await page.locator(id("about-settings")).waitFor();
        const block = page.locator(id("about-build-info"));
        await expect(block).not.toContainText("unknown");
        await expect(block).toContainText("2026");
        await expect(block).toContainText(ABOUT_BUILD_INFO.buildBranch);
        await settle(page);
        await audit(page, id("overlay-view"), "about-build-date");
        await page.locator(id("overlay-view")).screenshot({ path: shot("about-build-date") });
      });

      test("Report a problem shows what it would prefill", async ({ page }) => {
        await boot(page, theme);
        await openGearMenu(page);
        await page.locator(id("settings-menu-report-problem")).click();
        const dialog = page.locator(id("report-problem-dialog"));
        await dialog.waitFor();
        await expect(page.locator(id("report-problem-preview-version"))).toHaveText("v0.1.0");
        await expect(page.locator(id("report-problem-preview-build"))).toHaveText("visual");
        await expect(page.locator(id("report-problem-preview"))).toContainText("OS");
        await expect(page.locator(id("report-problem-copy-build-info"))).toBeVisible();
        await settle(page);
        await audit(page, id("report-problem-dialog"), "report-problem");
        await dialog.screenshot({ path: shot("report-problem") });
      });

      test("Report a problem runs the export and comes back to it (#7020)", async ({ page }) => {
        await boot(page, theme, REPORT_HUB_ANSWERS);
        await openGearMenu(page);
        await page.locator(id("settings-menu-report-problem")).click();
        await page.locator(id("report-problem-dialog")).waitFor();
        await page.locator(id("report-problem-export-diagnostics")).click();

        const exportDialog = page.locator(id("diagnostics-export-dialog"));
        await exportDialog.waitFor();
        await page.locator(id("diagnostics-export-entry-logs/termihub.log")).click();
        await expect(page.locator(id("diagnostics-export-preview-text"))).toContainText(
          "[user]@[host] ([ip])"
        );
        await settle(page);
        await audit(page, id("diagnostics-export-dialog"), "export-preview");
        await exportDialog.screenshot({ path: shot("export-preview") });

        await page.locator(id("diagnostics-export-save")).click();
        const dialog = page.locator(id("report-problem-dialog"));
        await dialog.waitFor();
        await expect(page.locator(id("report-problem-saved-export"))).toContainText(
          "termihub-diagnostics-2026-12-08.zip"
        );
        await expect(page.locator(id("report-problem-reveal-export"))).toBeVisible();
        await settle(page);
        await audit(page, id("report-problem-dialog"), "report-problem-hub");
        await dialog.screenshot({ path: shot("report-problem-hub") });
      });

      test("Export diagnostics accounts for every saved agent (#9170)", async ({ page }) => {
        await boot(page, theme, AGENT_EXPORT_SCENARIO.answers, AGENT_EXPORT_SCENARIO.rejects);
        await openGearMenu(page);
        await page.locator(id("settings-menu-export-diagnostics")).click();
        const exportDialog = page.locator(id("diagnostics-export-dialog"));
        await exportDialog.waitFor();
        const report = "crash-20261224T180211Z-4242.txt";
        // Named by its date, the file name second, with View report.
        await expect(
          page.locator(id(`diagnostics-agent-report-agent-lab-time-${report}`))
        ).not.toContainText("crash-");
        await expect(
          page.locator(id(`diagnostics-agent-report-agent-lab-view-${report}`))
        ).toBeVisible();
        // The agents that are not connected are named, with Connect agent.
        for (const agent of ["agent-edge", "agent-down"]) {
          await expect(page.locator(id(`diagnostics-agent-not-listed-${agent}`))).toContainText(
            "Not connected"
          );
          await expect(page.locator(id(`diagnostics-agent-connect-${agent}`))).toBeVisible();
        }
        // A failed listing says why, with Retry.
        await expect(page.locator(id("diagnostics-agent-logs-error"))).toContainText(
          "the agent manager is busy"
        );
        await expect(page.locator(id("diagnostics-agent-logs-error-retry"))).toBeVisible();
        await settle(page);
        await audit(page, id("diagnostics-export-dialog"), "export-agents");
        await exportDialog.screenshot({ path: shot("export-agents") });
      });
    });
  }
}
