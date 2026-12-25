/**
 * #7141: Settings shows what the status bar and the gear already show.
 *
 * - The Settings nav marks Passwords (keychain can't be reached), Updates (an
 *   app update is ready) and Plugins (a plugin update waits) with the gear's
 *   dot, and each tab's name says the mark;
 * - Settings ▸ Passwords in master password mode says Locked / Unlocked with
 *   Lock now / Unlock…;
 * - the palette lists "Lock saved passwords" in master password mode.
 *
 * Dark and Light, to `screens/settings-attention/`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const THEMES = ["dark", "light"] as const;
const id = (testId: string) => `[data-testid="${testId}"]`;

const RELEASE_APP_INFO = { version: "0.1.0", gitHash: "visual", isDev: false, buildBranch: "main" };

const UPDATE = {
  available: true,
  latestVersion: "0.2.0",
  releaseUrl: "https://github.com/armaxri/termiHub/releases/tag/v0.2.0",
  releaseNotes: "- Faster reconnects",
  isSecurity: false,
  channel: "stable",
  outcome: "updateAvailable",
  installMethod: "inApp",
};

test.use({ viewport: { width: 1280, height: 800 } });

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
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/** Open Settings on `category`. */
async function openSettings(page: Page, category: string): Promise<void> {
  await page.evaluate((c) => {
    const state = window.__visual.store.getState() as unknown as {
      openSettingsTab(opts: { category: string }): void;
    };
    state.openSettingsTab({ category: c });
  }, category);
  await page.locator(id("settings-panel")).waitFor();
  await settle(page);
}

async function shoot(page: Page, target: Locator, name: string, testInfo: TestInfo) {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await expect(target).toBeVisible();
    const file = join(SCREENS, "settings-attention", `${name}-${theme}.png`);
    await target.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`settings attention ${name} (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }
}

test("the Settings nav marks Passwords, Updates and Plugins", async ({ page }, testInfo) => {
  await boot(page, {
    populated: true,
    credentialStore: { mode: "os_keychain", status: "unavailable" },
    answers: { get_app_info: RELEASE_APP_INFO, check_for_updates: UPDATE },
  });
  await page.evaluate(async () => {
    const visual = window.__visual;
    const store = visual.store as unknown as {
      getState(): { checkForUpdates(manual: boolean): Promise<void> };
      setState(partial: Record<string, unknown>): void;
    };
    await store.getState().checkForUpdates(true);
    store.setState({
      plugins: [
        {
          manifest: {
            id: "kube-exec",
            name: "Kubernetes Exec",
            version: "1.0.0",
            author: "",
            description: "",
            license: "MIT",
            apiVersion: "1.0",
            platforms: ["linux", "macos", "windows"],
            permissions: [],
            extensions: {},
          },
          state: "active",
          installedAt: 0,
        },
      ],
      updateNotificationDismissed: true,
    });
    visual.pluginUpdates.setState({
      indexOffers: {
        "kube-exec": {
          entry: { id: "kube-exec", version: "1.1.0" },
          installedVersion: "1.0.0",
          installStatus: "updateAvailable",
          installable: true,
        },
      },
    });
  });
  await openSettings(page, "general");

  await expect(page.locator(id("settings-nav-security-dot"))).toHaveClass(/status-dot--notice/);
  await expect(page.locator(id("settings-nav-security"))).toHaveAttribute(
    "aria-label",
    // The harness's Desktop Chrome user agent is Windows (#7183).
    "Passwords, Credential Manager unavailable"
  );
  await expect(page.locator(id("settings-nav-updates-dot"))).toHaveClass(/status-dot--notice/);
  await expect(page.locator(id("settings-nav-updates"))).toHaveAttribute(
    "aria-label",
    "Updates, Update available"
  );
  await expect(page.locator(id("settings-nav-plugins-dot"))).toHaveClass(/status-dot--notice/);
  await expect(page.locator(id("settings-nav-plugins"))).toHaveAttribute(
    "aria-label",
    "Plugins, 1 update available"
  );
  await expect(page.locator(id("settings-nav-general-dot"))).toHaveCount(0);
  await shoot(page, page.locator(id("settings-category-nav")), "nav-dots", testInfo);

  // The narrow window's icon strip carries the same dots.
  await page.setViewportSize({ width: 800, height: 600 });
  await settle(page);
  await expect(page.locator(id("settings-category-strip"))).toBeVisible();
  await shoot(page, page.locator(id("settings-category-strip")), "nav-dots-compact", testInfo);
});

test("Passwords says the lock state with Lock now / Unlock…", async ({ page }, testInfo) => {
  await boot(page, {
    populated: true,
    credentialStore: { mode: "master_password", status: "unlocked" },
  });
  await openSettings(page, "security");

  const line = page.locator(id("password-lock-state"));
  await expect(page.locator(id("password-lock-state-text"))).toHaveText(
    "Unlocked · locks after 15 min idle"
  );
  await expect(page.locator(id("password-lock-now-btn"))).toHaveText("Lock now");
  // Nothing waits on Passwords in master password mode.
  await expect(page.locator(id("settings-nav-security-dot"))).toHaveCount(0);
  await shoot(page, line.locator(".."), "passwords-unlocked", testInfo);

  await page.evaluate(() => {
    const store = window.__visual.store as unknown as {
      setState(partial: Record<string, unknown>): void;
    };
    store.setState({ credentialStoreStatus: { mode: "master_password", status: "locked" } });
  });
  await expect(page.locator(id("password-lock-state-text"))).toHaveText("Locked");
  await expect(page.locator(id("password-unlock-btn"))).toHaveText("Unlock…");
  await shoot(page, line.locator(".."), "passwords-locked", testInfo);
});

test('the palette offers "Lock saved passwords" in master password mode', async ({
  page,
}, testInfo) => {
  await boot(page, {
    populated: true,
    credentialStore: { mode: "master_password", status: "unlocked" },
  });
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      setCommandPaletteOpen(open: boolean): void;
    };
    state.setCommandPaletteOpen(true);
  });
  await page.locator(id("command-palette-input")).fill("lock passwords");
  const row = page.locator(id("command-palette-item-command:lock-passwords"));
  await expect(row).toBeVisible();
  await expect(row).toContainText("Lock saved passwords");
  await shoot(page, page.locator(id("command-palette")), "palette-lock", testInfo);
});
