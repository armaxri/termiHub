/**
 * #7160: plugin flows that used to end on a dead end, for a usability review.
 *
 * - "Check for updates" with failed checks beside a found update: the failure
 *   toast names the plugins and offers Retry, and each failed row carries the
 *   "Update check failed" failure glyph beside the amber update dot, with a
 *   reason line and its own Retry (#9307). The update's row menu leads with
 *   Update to vX… (#9307).
 * - Uninstall from the detail tab: the tab closes and a toast confirms it.
 * - The plugin-exit strip of a plugin turned off after repeated crashes:
 *   Switch on… instead of a dead Restart session, under the failure octagon
 *   (#8286), with the raw exit reason behind Details and no dismiss "x"
 *   (#9666).
 * - A crashed plugin's tab in the app: its failed mark is named by the strip's
 *   heading, not "Connection failed" (#8288).
 *
 * Each state is screenshotted in Dark and Light to `screens/plugin-dead-ends/`.
 * The detail tab's missing-plugin card is caught by surfaces.spec.ts.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { clickToolbarAction } from "./toolbarAction";
import { boot as bootApp, id } from "./captureKit";

// This spec shows a failure toast on purpose: one shot shows the failure toast of a failed plugin update check (#10070).
test.use({ failureToastInShots: true });

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = ["dark", "light"] as const;

test.use({ viewport: { width: 1280, height: 800 } });

/** An installed, active plugin that publishes its own updates. */
function plugin(id: string, name: string) {
  return {
    manifest: {
      id,
      name,
      version: "1.0.0",
      author: "Visual",
      description: `${name} for the visual check`,
      license: "MIT",
      apiVersion: "1.0",
      platforms: ["linux", "macos", "windows"],
      permissions: [],
      extensions: {},
      updateUrl: `https://plugins.example.com/${id}/update.json`,
    },
    state: "active",
    installedAt: Date.parse("2026-10-01T12:00:00Z"),
  };
}

const PLUGINS = [
  plugin("kube-exec", "Kubernetes Exec"),
  plugin("docker-exec", "Docker Exec"),
  plugin("serial-tools", "Serial Tools"),
  plugin("syslog", "Syslog Highlighter"),
];

/** `check_plugin_updates`: one update, two failed checks, one up to date. */
const CHECK_RESULTS = [
  {
    pluginId: "kube-exec",
    outcome: {
      pluginId: "kube-exec",
      installedVersion: "1.0.0",
      latestVersion: "1.1.0",
      status: "updateAvailable",
      downloadUrl: "https://plugins.example.com/kube-exec.termihub-plugin",
      sha256: "0".repeat(64),
      minHostAbi: "1.0",
    },
  },
  { pluginId: "docker-exec", error: "The update server answered 404 Not Found" },
  { pluginId: "serial-tools", error: "The update server answered 404 Not Found" },
  {
    pluginId: "syslog",
    outcome: {
      pluginId: "syslog",
      installedVersion: "1.0.0",
      latestVersion: "1.0.0",
      status: "upToDate",
      downloadUrl: "https://plugins.example.com/syslog.termihub-plugin",
      sha256: "0".repeat(64),
      minHostAbi: "1.0",
    },
  },
];

const EMPTY_INDEX = {
  url: "https://plugins.example.com/index.json",
  isDefault: true,
  signature: "verified",
  entries: [],
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, scenario: VisualScenario): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(async () => {
    await window.__visual.store.getState().loadPlugins();
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

async function showPlugins(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== "plugins" || state.sidebarCollapsed) state.setSidebarView("plugins");
  });
  await page.locator("[data-testid=plugin-manager]").waitFor();
}

async function shoot(
  page: Page,
  target: Locator,
  name: string,
  testInfo: TestInfo,
  themes: readonly string[] = THEMES
): Promise<void> {
  for (const theme of themes) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await expect(target).toBeVisible();
    const file = join(SCREENS, "plugin-dead-ends", `${name}-${theme}.png`);
    await target.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`plugin dead ends ${name} (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }
}

test("a failed update check names the plugins, offers Retry and marks their rows", async ({
  page,
}, testInfo) => {
  await boot(page, {
    answers: {
      list_plugins: PLUGINS,
      check_plugin_updates: CHECK_RESULTS,
      fetch_plugin_index: EMPTY_INDEX,
    },
  });
  await showPlugins(page);
  await clickToolbarAction(page, "plugin-check-updates", "plugin-toolbar-overflow");

  const toast = page.locator("[data-testid=plugin-check-updates-failed]");
  await expect(toast).toContainText("Couldn't check “Docker Exec” and “Serial Tools” for updates");
  await expect(toast).toContainText("The update server answered 404 Not Found");
  await expect(page.locator("[data-testid=plugin-check-updates-retry]")).toBeVisible();

  // The found update still shows; the failed rows carry the failure glyph,
  // each the row's one mark (#8147), told from the amber dot by more than
  // colour (#9307), and say why under the row with Retry.
  await expect(page.locator("[data-testid=plugin-update-badge-kube-exec] .status-dot")).toHaveClass(
    /status-dot--notice/
  );
  for (const id of ["docker-exec", "serial-tools"]) {
    const mark = page.locator(`[data-testid=plugin-update-failed-${id}]`);
    await expect(mark.locator('[data-icon="failure"]')).toHaveCount(1);
    await expect(mark.locator(".status-dot")).toHaveCount(0);
    await expect(mark).toHaveAttribute("aria-label", "Update check failed");
    await expect(page.locator(`[data-testid=plugin-reason-${id}]`)).toContainText(
      "Couldn't check for updates: The update server answered 404 Not Found"
    );
    await expect(
      page.locator(`[data-testid=plugin-reason-step-retryUpdateCheck-${id}]`)
    ).toHaveText("Retry");
  }
  await expect(page.locator("[data-testid=plugin-update-failed-syslog]")).toHaveCount(0);
  await expect(page.locator("[data-testid=plugin-update-failed-kube-exec]")).toHaveCount(0);
  await expect(page.locator("[data-testid=plugin-reason-kube-exec]")).toHaveCount(0);

  await shoot(page, page.locator("[data-testid=sidebar]"), "plugins-check-failed", testInfo);
  await shoot(page, toast, "toast-check-failed", testInfo);

  // #9307: the update's row menu leads with Update to vX…, as an agent's
  // Update agent….
  await page.keyboard.press("Escape");
  await page.locator("[data-testid=plugin-row-kube-exec]").click({ button: "right" });
  const update = page.locator("[data-testid=plugin-menu-update-kube-exec]");
  await expect(update).toHaveText("Update to v1.1.0…");
  const menu = page.locator("[role=menu]");
  await expect(menu).toBeVisible();
  await shoot(page, page.locator("[data-testid=sidebar]"), "plugins-update-menu", testInfo);
});

test("uninstall closes the detail tab and confirms with a toast", async ({ page }, testInfo) => {
  await boot(page, { answers: { list_plugins: PLUGINS } });
  await showPlugins(page);
  await page.locator("[data-testid=plugin-row-docker-exec]").click();
  const detail = page.locator("[data-testid=plugin-detail]");
  await expect(detail).toContainText("Docker Exec");

  // The mock's list_plugins answers the same list afterwards: only the tab
  // and the toast are under test.
  await detail.locator("[data-testid=plugin-action-uninstall]").click();
  await page.locator("[data-testid=plugin-uninstall-confirm]").click();

  await expect(page.locator("[data-testid=plugin-detail]")).toHaveCount(0);
  await expect(page.locator("[data-testid=plugin-detail-missing]")).toHaveCount(0);
  const toast = page.locator("[data-sonner-toast]", { hasText: "Uninstalled Docker Exec" });
  await expect(toast).toBeVisible();
  await shoot(page, toast, "toast-uninstalled", testInfo, ["dark"]);
});

for (const theme of THEMES) {
  test(`an auto-disabled plugin's strip offers Switch on… (${theme})`, async ({
    page,
  }, testInfo) => {
    await page.goto(`/tests/visual/harness/plugin-exit.html?theme=${theme}`);
    const strip = page.locator("[data-testid=terminal-plugin-exit]");
    // #9850: the text names why; its Switch on… button says what to do.
    await expect(strip).toContainText("Switched off after 3 crashes.");
    await expect(strip).not.toContainText("Switch it on from its page");
    await expect(page.locator("[data-testid=terminal-plugin-exit-reenable-btn]")).toHaveText(
      "Switch on…"
    );
    await expect(page.locator("[data-testid=terminal-plugin-exit-restart-btn]")).toHaveCount(0);
    // #9666: the raw exit text sits behind a collapsed Details, and Close tab
    // is the strip's one close control.
    const details = page.locator("[data-testid=terminal-plugin-exit-reason-details]");
    await expect(details).toBeVisible();
    await expect(details).not.toHaveAttribute("open", /.*/);
    await expect(page.locator("[data-testid=terminal-plugin-exit-reason]")).toBeHidden();
    await expect(
      page.locator("[data-testid=plugin-exit-slot] .ui-pane-notice__dismiss")
    ).toHaveCount(0);
    await expectFailureGlyph(page);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const file = join(SCREENS, "plugin-dead-ends", `strip-auto-disabled-${theme}.png`);
    await page.locator("[data-testid=plugin-exit-slot]").screenshot({ path: file });
    await testInfo.attach(`plugin exit strip auto-disabled (${theme})`, {
      path: file,
      contentType: "image/png",
    });

    // A crash termiHub restarted from keeps Restart session.
    await page.goto(`/tests/visual/harness/plugin-exit.html?theme=${theme}&state=restarted`);
    await expect(page.locator("[data-testid=terminal-plugin-exit]")).toContainText(
      "termiHub restarted the plugin (1 of 3)."
    );
    await expect(page.locator("[data-testid=terminal-plugin-exit-restart-btn]")).toBeEnabled();
    await expect(page.locator("[data-testid=terminal-plugin-exit-reenable-btn]")).toHaveCount(0);
    await expectFailureGlyph(page);
  });
}

/**
 * #8286: a plugin crash is a failure, so its strip draws the red failure
 * octagon, never the crossed monitor that means "taken over by another
 * termiHub".
 */
async function expectFailureGlyph(page: Page): Promise<void> {
  const slot = page.locator("[data-testid=plugin-exit-slot]");
  const icon = slot.locator("[data-testid=terminal-plugin-exit-icon]");
  await expect(icon).toHaveClass(/lucide-octagon-x/);
  await expect(icon).toHaveClass(/ui-meaning-tone--failure/);
  await expect(slot.locator("svg.lucide-monitor-x")).toHaveCount(0);
}

/**
 * #8288: a crashed plugin's tab draws the failed mark, and the mark's name is
 * its pane strip's heading, never the generic "Connection failed".
 */
for (const [kind, heading] of [
  ["crashed", "The plugin stopped unexpectedly"],
  ["outOfMemory", "The plugin used too much memory"],
] as const) {
  test(`a plugin tab's mark (${kind}) is named by its strip's heading`, async ({ page }) => {
    await bootApp(page, { populated: true, terminal: true }, "dark");
    const tab = await page.evaluate(
      () =>
        window.__visual.store
          .getState()
          .addTab(
            "Acme Modbus",
            "local",
            { type: "local", config: {} },
            { contentType: "terminal" }
          ) as string
    );
    await page.evaluate(
      ([t, k]) =>
        window.__visual.setSessions({
          [t]: {
            status: "disconnected",
            reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
            endReason: "unexpected",
            pluginExit: {
              pluginId: "acme-modbus",
              pluginName: "Acme Modbus Terminal",
              kind: k,
              message: "plugin process exited with signal 11",
            },
          },
        }),
      [tab, kind] as const
    );
    const strip = page.locator(id("terminal-plugin-exit"));
    const stripHeading = strip.locator(".ui-pane-notice__heading");
    await expect(stripHeading).toHaveText(heading);
    const mark = page.locator(id(`tab-state-dot-${tab}`));
    await expect(mark).toHaveClass(/tab__state-dot--failed/);
    await expect(mark).toHaveAttribute("aria-label", (await stripHeading.textContent()) ?? "");
    // The tab's one tooltip names the state (#9751).
    await expect(page.locator(id(`tab-${tab}`))).toHaveAttribute(
      "data-tooltip",
      new RegExp(heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    );
  });
}
