/**
 * #7074: when the OS keychain can't be reached, the status bar says so. The
 * indicator reads "<store> unavailable" with the amber attention dot (#6901),
 * its accessible name says saved passwords can't be read or saved, and a click
 * opens Settings ▸ Passwords, where the notice and "Use Master password
 * instead" are. A working store keeps a static label.
 *
 * #7183: the store is named for the platform. The harness renders with
 * Playwright's Desktop Chrome user agent, a Windows one ("Credential
 * Manager"); a second pass renders with a Linux one ("Keyring", the Secret
 * Service keyring). Neither says "Keychain", and the Passwords page's notice
 * gives that platform's own next step.
 *
 * Status bar at 800x600 and 1280x800, Dark and Light, and the Passwords page
 * at 1280x800, to `screens/keychain-status/` (Linux files prefixed `linux-`).
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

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
const SIZES = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
] as const;
const INDICATOR = "[data-testid=credential-store-indicator]";
const NOTICE = "[data-testid=os-keychain-unavailable]";
const LINUX_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/120.0.0.0 Safari/537.36";

/** What one platform's pass expects to read (#7183). */
interface PlatformCopy {
  /** File-name prefix of its screenshots. */
  prefix: string;
  /** The status-bar chip's word. */
  chip: string;
  /** The store in a sentence. */
  place: string;
  /** Part of that platform's next step in the notice. */
  hint: RegExp;
}

const LINUX: PlatformCopy = {
  prefix: "linux-",
  chip: "Keyring",
  place: "the Secret Service keyring",
  hint: /GNOME Keyring or KWallet/,
};
const WINDOWS: PlatformCopy = {
  prefix: "",
  chip: "Credential Manager",
  place: "Windows Credential Manager",
  hint: /sign out of Windows/,
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, status: "unavailable" | "unlocked"): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    { credentialStore: { mode: "os_keychain", status } } as VisualScenario
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.locator(INDICATOR).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

async function shootBar(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    for (const theme of THEMES) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await settle(page);
      const indicator = page.locator(INDICATOR);
      await expect(indicator).toBeVisible();
      // The whole indicator fits inside the window at both sizes.
      const box = await indicator.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width).toBeLessThanOrEqual(size.width);
      const file = join(
        SCREENS,
        "keychain-status",
        `${name}-${size.width}x${size.height}-${theme}.png`
      );
      await page
        .locator("[data-testid=status-bar]")
        .screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`keychain ${name} ${size.width}x${size.height} (${theme})`, {
        path: file,
        contentType: "image/png",
      });
    }
  }
}

async function shootPasswords(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "keychain-status", `${name}-1280x800-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`passwords ${name} (${theme})`, { path: file, contentType: "image/png" });
  }
}

function platformTests(copy: PlatformCopy): void {
  test("an unreachable store says so in the status bar and opens Passwords", async ({
    page,
  }, testInfo) => {
    await boot(page, "unavailable");

    const indicator = page.locator(INDICATOR);
    await expect(indicator).toHaveText(`${copy.chip} unavailable`);
    await expect(indicator).toHaveAttribute("data-state", "unavailable");
    await expect(indicator).toHaveAttribute("aria-label", /saved passwords can't be read or saved/);
    await expect(indicator).toHaveAttribute("aria-label", new RegExp(`can't reach ${copy.place}`));
    await expect(page.locator("[data-testid=credential-store-indicator-dot]")).toHaveClass(
      /attention-mark--notice/
    );
    await shootBar(page, `${copy.prefix}unavailable`, testInfo);

    await indicator.click();
    const notice = page.locator(NOTICE);
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(`termiHub can't reach ${copy.place}`);
    await expect(notice).toContainText(copy.hint);
    await expect(notice).not.toContainText(/keychain/i);
    await expect(page.locator("[data-testid=storage-mode-os-keychain]")).not.toContainText(
      /keychain|unlocked with your login/i
    );
    await shootPasswords(page, `${copy.prefix}passwords-unavailable`, testInfo);
  });

  test("a working store keeps its static label", async ({ page }, testInfo) => {
    await boot(page, "unlocked");

    const indicator = page.locator(INDICATOR);
    await expect(indicator).toHaveText(copy.chip);
    await expect(indicator).toHaveAttribute("data-state", "available");
    await expect(page.locator("[data-testid=credential-store-indicator-dot]")).toHaveCount(0);
    await shootBar(page, `${copy.prefix}available`, testInfo);
  });
}

test.describe("Windows (the harness's Desktop Chrome user agent)", () => {
  platformTests(WINDOWS);
});

test.describe("Linux", () => {
  test.use({ userAgent: LINUX_UA });
  platformTests(LINUX);
});
