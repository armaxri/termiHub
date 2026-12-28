/**
 * #9875: every File browser status placeholder offers a way on. A serial tab
 * ("Serial port connections have no file system") offers Browse this computer;
 * an SSH tab while the global File browser setting is off offers Turn on in
 * settings, then Browse this computer. Both at 800x600, where the sidebar is
 * narrowest. Screenshots land in screens/file-browser-placeholder-actions/.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts fileBrowserPlaceholderActions --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "file-browser-placeholder-actions");
const id = (testId: string) => `[data-testid="${testId}"]`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot the harness with `scenario`, open `tab` and show the File browser. */
async function openTab(
  page: Page,
  scenario: VisualScenario,
  tab: { title: string; type: string; config: Record<string, unknown> }
): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((sc) => {
    window.__VISUAL_SCENARIO__ = sc;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.evaluate((t) => {
    const store = window.__visual.store as unknown as {
      getState(): {
        addTab(
          title: string,
          connectionType: string,
          config: unknown,
          options: { contentType: string }
        ): string;
      };
      setState(patch: Record<string, unknown>): void;
    };
    store.getState().addTab(
      t.title,
      t.type,
      { type: t.type, config: t.config },
      {
        contentType: "terminal",
      }
    );
    store.setState({ sidebarView: "files", sidebarCollapsed: false });
  }, tab);
}

test.describe("File browser placeholder actions at 800x600 (#9875)", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("a serial tab offers Browse this computer", async ({ page }) => {
    await openTab(
      page,
      { builtinTypes: true },
      { title: "Serial /dev/ttyUSB0", type: "serial", config: { port: "/dev/ttyUSB0" } }
    );
    const placeholder = page.locator(id("file-browser-placeholder"));
    await expect(placeholder).toContainText("Serial port connections have no file system");
    await expect(page.locator(id("file-browser-placeholder-browse-local"))).toHaveText(
      "Browse this computer"
    );
    await settle(page);
    await page.screenshot({ path: join(DIR, "serial-tab--800x600.png") });
  });

  test("browsing turned off in Settings offers to turn it on", async ({ page }) => {
    await openTab(
      page,
      { builtinTypes: true, settingsOverrides: { fileBrowserEnabled: false } },
      { title: "build-host", type: "ssh", config: { host: "build-host", port: 22 } }
    );
    const placeholder = page.locator(id("file-browser-placeholder"));
    await expect(placeholder).toContainText("File browsing is turned off for this connection");
    const turnOn = page.locator(id("file-browser-placeholder-file-browser-setting"));
    await expect(turnOn).toHaveText("Turn on in settings");
    await expect(turnOn).toHaveClass(/ui-btn--primary/);
    await expect(page.locator(id("file-browser-placeholder-browse-local"))).toBeVisible();
    await settle(page);
    await page.screenshot({ path: join(DIR, "browsing-off--800x600.png") });
  });
});
