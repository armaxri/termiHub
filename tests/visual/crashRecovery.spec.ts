/**
 * After a crash (#8573), in the rendered app at 800x600 in dark, light and both
 * high-contrast themes:
 *
 * - the next-start crash notice says termiHub quit unexpectedly and what
 *   became of the tabs (here: Always mode, three tabs reopened);
 * - the crash report viewer is titled with the crash's date and names the
 *   build above the raw text, and Report a problem and Export diagnostics draw
 *   their one meaning glyph;
 * - Settings ▸ General lists the crash reports by date and version, with
 *   "View report".
 *
 * And for a remote agent (#10134), at 800x600 and 1280x800 in dark and light:
 *
 * - the notice that an agent crashed since it was last connected;
 * - the viewer listing the agent's crash reports (its row's "Crash reports…"),
 *   and one of them opened from that list, its title naming the agent
 *   (#10171), as it does opened from the notice.
 *
 * And this computer's own crash reports (#10198), at 800x600 and 1280x800 in
 * dark and light:
 *
 * - the gear menu's Help group with "Crash reports…" below Log viewer;
 * - the list of every local report (seven, more than Settings' five), opened
 *   from there, and Settings' "Show all (7)".
 *
 * Screenshots land in `test-results/screens/crash-recovery/`.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts tests/visual/crashRecovery.spec.ts --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import { parkPointer } from "./parkPointer";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "crash-recovery");
const THEMES = ["dark", "light", "high-contrast-dark", "high-contrast-light"];
const id = (testId: string) => `[data-testid="${testId}"]`;
const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";

const NAME = "crash-20261224T180211Z-4242.txt";
const REPORT = [
  "termiHub crash report",
  "=====================",
  "app:       termihub",
  "version:   0.1.0",
  "commit:    1a2b3c4d5e6f",
  "os:        linux (unix, x86_64)",
  "time:      2026-12-24T18:02:11Z",
  "thread:    main",
  "location:  src/terminal/manager.rs:212:9",
  "",
  "message:",
  "called `Option::unwrap()` on a `None` value",
  "",
  "backtrace:",
  "(not captured)",
].join("\n");

test.use({ viewport: { width: 800, height: 600 }, timezoneId: "UTC", locale: "en-US" });

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    {
      populated: true,
      answers: {
        get_crash_report_notice: { name: NAME, path: `/logs/crash-reports/${NAME}`, total: 1 },
        list_crash_reports: [{ name: NAME, size: REPORT.length }],
        read_crash_report: REPORT,
      },
    }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => {
    window.__visual.applyTheme(t);
    window.__visual.startupRestore.setState({ outcome: { kind: "reopened", tabCount: 3 } });
  }, theme);
}

async function audit(page: Page, root: string): Promise<void> {
  const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
  expect.soft(issues, JSON.stringify(issues, null, 2)).toEqual([]);
}

for (const theme of THEMES) {
  test.describe(`crash recovery 800x600 ${theme}`, () => {
    test("the crash notice says what happened to the tabs", async ({ page }) => {
      await boot(page, theme);
      const notice = page.locator(id("crash-report-notice"));
      await expect(notice).toBeVisible();
      await expect(notice).toContainText("termiHub quit unexpectedly last time.");
      await expect(page.locator(id("crash-report-notice-tabs"))).toHaveText(
        "Your 3 tabs were reopened; shells started fresh."
      );
      await expect(notice).toContainText("Nothing was sent anywhere.");
      await settle(page);
      await audit(page, id("crash-report-notice"));
      await page.screenshot({ path: join(DIR, `notice--${theme}.png`) });
    });

    test("the viewer names the date and the build", async ({ page }) => {
      await boot(page, theme);
      await page.locator(id("crash-report-notice-view")).click();
      const viewer = page.locator(id("crash-report-viewer"));
      await expect(viewer).toBeVisible();
      await expect(viewer).toContainText("Crash report — Dec 24, 2026, 6:02 PM");
      await expect(page.locator(id("crash-report-viewer-build"))).toHaveText(
        "Version 0.1.0 · build 1a2b3c4d5 · linux (unix, x86_64)"
      );
      await expect(page.locator(`${id("crash-report-viewer-report")} svg.lucide-bug`)).toHaveCount(
        1
      );
      await expect(
        page.locator(`${id("crash-report-viewer-export")} svg.lucide-file-archive`)
      ).toHaveCount(1);
      await settle(page);
      await audit(page, id("crash-report-viewer"));
      await page.screenshot({ path: join(DIR, `viewer--${theme}.png`) });
    });

    test("Settings lists the reports by date and version", async ({ page }) => {
      await boot(page, theme);
      await page.evaluate(() => {
        void window.__visual.store.getState().openSettingsTab({ category: "general" });
      });
      await page.locator(SETTINGS_PANEL).waitFor();
      const list = page.locator(id("settings-crash-reports"));
      await list.scrollIntoViewIfNeeded();
      await expect(page.locator(id(`settings-crash-report-time-${NAME}`))).toHaveText(
        "Dec 24, 2026, 6:02 PM · Version 0.1.0"
      );
      await expect(list).toContainText(NAME);
      await expect(page.locator(id(`settings-crash-report-view-${NAME}`))).toHaveText(
        "View report"
      );
      await settle(page);
      await audit(page, id("settings-crash-reports"));
      await list.screenshot({ path: join(DIR, `general-list--${theme}.png`) });
    });
  });
}

const AGENT = "agent-lab";
const AGENT_NAME = "Raspberry Pi in the lab behind the office firewall";
/** The agent's report: the same shape, written by the agent on its host. */
const AGENT_REPORT = REPORT.replace("app:       termihub", "app:       termihub-agent").replace(
  "src/terminal/manager.rs:212:9",
  "src/session/manager.rs:88:14"
);
const AGENT_REPORTS = [
  { name: NAME, size: 3_412 },
  { name: "crash-20261219T071503Z-977.txt", size: 2_980 },
];

/** Boot with the lab agent's crash reports and, with `notice`, its new-crash notice. */
async function bootAgent(page: Page, theme: string, notice: boolean): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    {
      populated: true,
      answers: {
        get_agent_crash_notices: notice ? [{ agentId: AGENT, name: NAME, newCount: 2 }] : [],
        list_agent_crash_reports: [{ agentId: AGENT, supported: true, reports: AGENT_REPORTS }],
        read_agent_crash_report: AGENT_REPORT,
      },
    }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => {
    const store = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (store.sidebarView !== "connections") store.setSidebarView("connections");
    window.__visual.applyTheme(t);
  }, theme);
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of ["dark", "light"]) {
    test.describe(`agent crash reports ${size} ${theme} (#10134)`, () => {
      test.use({ viewport });

      test("the agent crash notice names the agent and the new reports", async ({ page }) => {
        await bootAgent(page, theme, true);
        const notice = page.locator(id(`agent-crash-notice-${AGENT}`));
        await expect(notice).toBeVisible();
        await expect(notice).toContainText(
          `Agent “${AGENT_NAME}” crashed since it was last connected.`
        );
        await expect(notice).toContainText("2 new crash reports were saved on that host.");
        await expect(page.locator(id(`agent-crash-notice-view-${AGENT}`))).toHaveText(
          "View report"
        );
        await parkPointer(page);
        await settle(page);
        await audit(page, id(`agent-crash-notice-${AGENT}`));
        await page.screenshot({ path: join(DIR, `agent-notice--${size}--${theme}.png`) });

        // #10171: opened from the notice, the report names its agent in the title.
        await page.locator(id(`agent-crash-notice-view-${AGENT}`)).click();
        await expect(page.locator(".ui-modal__title")).toHaveText(
          `Crash report — ${AGENT_NAME} — Dec 24, 2026, 6:02 PM`
        );
      });

      test("the viewer lists the agent's reports by date", async ({ page }) => {
        await bootAgent(page, theme, false);
        await page.locator(id(`agent-more-${AGENT}`)).focus();
        await page.keyboard.press("Enter");
        await page.locator(id(`agent-crash-reports-${AGENT}`)).click();
        const viewer = page.locator(id("crash-report-viewer"));
        await expect(viewer).toContainText(`Crash reports — ${AGENT_NAME}`);
        await expect(page.locator(id("agent-crash-reports-summary"))).toHaveText(
          `2 crash reports on ${AGENT_NAME}'s host. Nothing was sent anywhere.`
        );
        await expect(page.locator(id(`agent-crash-report-time-${NAME}`))).toContainText(
          "Dec 24, 2026, 6:02 PM"
        );
        await parkPointer(page);
        await settle(page);
        await audit(page, id("crash-report-viewer"));
        await page.screenshot({ path: join(DIR, `agent-list--${size}--${theme}.png`) });

        // A report opened from the list: the same viewer, read over the connection.
        await page.locator(id(`agent-crash-report-view-${NAME}`)).click();
        // #10171: the title names the agent the report is from.
        await expect(page.locator(".ui-modal__title")).toHaveText(
          `Crash report — ${AGENT_NAME} — Dec 24, 2026, 6:02 PM`
        );
        await expect(viewer).toContainText("A crash report from a connected agent");
        await expect(page.locator(id("crash-report-viewer-build"))).toBeVisible();
        await parkPointer(page);
        await settle(page);
        await audit(page, id("crash-report-viewer"));
        await page.screenshot({ path: join(DIR, `agent-report--${size}--${theme}.png`) });
      });
    });
  }
}

/**
 * Report a problem… from the viewer (#10197): the report is about the crash
 * on screen, so step 1 names when, which build, where and the message, the
 * same block a crash screen's report shows (#9372).
 */
for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of ["dark", "light"]) {
    test.describe(`report a problem from the crash viewer ${size} ${theme} (#10197)`, () => {
      test.use({ viewport });

      test("a local report goes into the report", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("crash-report-notice-view")).click();
        await expect(page.locator(id("crash-report-viewer-build"))).toBeVisible();
        await page.locator(id("crash-report-viewer-report")).click();
        const dialog = page.locator(id("report-problem-dialog"));
        await expect(dialog).toBeVisible();
        const crash = page.locator(id("report-problem-crash-text"));
        await expect(crash).toContainText("Crash report — Dec 24, 2026, 6:02 PM");
        await expect(crash).toContainText(
          "Build: Version 0.1.0 · build 1a2b3c4d5 · linux (unix, x86_64)"
        );
        await expect(crash).toContainText("Location: src/terminal/manager.rs:212:9");
        await expect(crash).toContainText("Message: called `Option::unwrap()` on a `None` value");
        await expect(crash).toContainText("The full report is in the diagnostics zip (step 2).");
        await parkPointer(page);
        await settle(page);
        await audit(page, id("report-problem-dialog"));
        await page.screenshot({ path: join(DIR, `viewer-report--${size}--${theme}.png`) });
      });

      test("an agent's report names the agent", async ({ page }) => {
        await bootAgent(page, theme, true);
        await page.locator(id(`agent-crash-notice-view-${AGENT}`)).click();
        await expect(page.locator(id("crash-report-viewer-build"))).toBeVisible();
        await page.locator(id("crash-report-viewer-report")).click();
        const crash = page.locator(id("report-problem-crash-text"));
        await expect(crash).toContainText(
          `Crash report from ${AGENT_NAME} — Dec 24, 2026, 6:02 PM`
        );
        await expect(crash).toContainText("Location: src/session/manager.rs:88:14");
        await parkPointer(page);
        await settle(page);
        await audit(page, id("report-problem-dialog"));
        await page.screenshot({ path: join(DIR, `agent-viewer-report--${size}--${theme}.png`) });
      });
    });
  }
}

/** Seven local reports: more than the five Settings shows (#10198). */
const LOCAL_REPORTS = Array.from({ length: 7 }, (_, i) => ({
  name: `crash-202612${String(24 - i * 3).padStart(2, "0")}T180211Z-${4242 + i}.txt`,
  size: REPORT.length,
}));

/** Boot with the seven local reports and no crash notice. */
async function bootLocalList(page: Page, theme: string): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    {
      populated: true,
      answers: {
        get_crash_report_notice: null,
        list_crash_reports: LOCAL_REPORTS,
        // No time line: each row takes its time from its own file name.
        read_crash_report: REPORT.replace(/^time: .*\n/m, ""),
      },
    }
  );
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
    test.describe(`this computer's crash reports ${size} ${theme} (#10198)`, () => {
      test.use({ viewport });

      test("the Help group opens the list of every report", async ({ page }) => {
        await bootLocalList(page, theme);
        await page.locator(id("activity-bar-settings")).click();
        const item = page.locator(id("settings-menu-crash-reports"));
        await expect(item).toContainText("Crash reports…");
        await parkPointer(page);
        await settle(page);
        await page
          .locator("[role=menu]")
          .screenshot({ path: join(DIR, `help-menu--${size}--${theme}.png`) });

        await item.click();
        const viewer = page.locator(id("crash-report-viewer"));
        await expect(page.locator(".ui-modal__title")).toHaveText("Crash reports — This computer");
        await expect(page.locator(id("local-crash-reports-summary"))).toHaveText(
          "7 crash reports on this computer. Nothing was sent anywhere."
        );
        await expect(viewer.locator(".crash-reports__row")).toHaveCount(7);
        await expect(
          page.locator(id(`local-crash-report-time-${LOCAL_REPORTS[0].name}`))
        ).toHaveText("Dec 24, 2026, 6:02 PM · Version 0.1.0");
        await expect(
          page.locator(id(`local-crash-report-time-${LOCAL_REPORTS[6].name}`))
        ).toHaveText("Dec 6, 2026, 6:02 PM · Version 0.1.0");
        await parkPointer(page);
        await settle(page);
        await audit(page, id("crash-report-viewer"));
        await page.screenshot({ path: join(DIR, `local-list--${size}--${theme}.png`) });

        // A report opened from the list returns to it on Close.
        await page.locator(id(`local-crash-report-view-${LOCAL_REPORTS[6].name}`)).click();
        await expect(page.locator(id("crash-report-viewer-build"))).toBeVisible();
        await page.locator(id("crash-report-viewer-close")).click();
        await expect(page.locator(id("local-crash-reports"))).toBeVisible();
      });

      test("Settings offers Show all beyond its newest five", async ({ page }) => {
        await bootLocalList(page, theme);
        await page.evaluate(() => {
          void window.__visual.store.getState().openSettingsTab({ category: "general" });
        });
        await page.locator(SETTINGS_PANEL).waitFor();
        const list = page.locator(id("settings-crash-reports"));
        await list.scrollIntoViewIfNeeded();
        await expect(list.locator(".crash-reports__row")).toHaveCount(5);
        const showAll = page.locator(id("settings-crash-reports-show-all"));
        await expect(showAll).toHaveText("Show all (7)");
        await parkPointer(page);
        await settle(page);
        await audit(page, id("settings-crash-reports"));
        await list.screenshot({ path: join(DIR, `general-show-all--${size}--${theme}.png`) });
        await showAll.click();
        await expect(page.locator(id("local-crash-reports"))).toBeVisible();
      });
    });
  }
}
