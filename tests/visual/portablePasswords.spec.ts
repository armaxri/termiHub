/**
 * #7200: a portable copy keeps its passwords with it. The first "Where should
 * termiHub keep passwords?" chooser pre-selects and recommends Master password
 * there, and the system store's card says it stays on this computer. Settings
 * ▸ Passwords warns while a portable copy keeps its passwords in the system
 * store and offers "Use Master password instead". An installed copy keeps the
 * system store pre-selected and shows no warning.
 *
 * The harness renders with Playwright's Desktop Chrome user agent, a Windows
 * one, so the store reads "Windows Credential Manager" (#7183).
 *
 * The chooser and the Passwords page at 800x600 and 1280x800, Dark and Light,
 * to `screens/portable-passwords/`.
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
const id = (testId: string) => `[data-testid="${testId}"]`;
const CHOOSER = id("credential-storage-chooser");
const NOTICE = id("portable-system-store-notice");
const NOTE = "Stays on this computer; it doesn't travel with the portable copy.";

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
  await page.evaluate(async () => {
    const state = window.__visual.store.getState() as unknown as {
      loadAppMode(): Promise<void>;
      loadCredentialStoreStatus(): Promise<void>;
    };
    await state.loadAppMode();
    await state.loadCredentialStoreStatus();
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

async function openChooser(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      requestStorageChoice(purpose?: string): Promise<unknown>;
    };
    void state.requestStorageChoice("setup");
  });
  await page.locator(CHOOSER).waitFor();
  await settle(page);
}

async function openPasswords(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      openSettingsTab(target: { category: string }): void;
    };
    state.openSettingsTab({ category: "security" });
  });
  await page.locator(id("storage-mode-group")).waitFor();
  await settle(page);
}

/** Screenshot `target` at every size and theme as `<name>-<w>x<h>-<theme>.png`. */
async function shoot(page: Page, name: string, testInfo: TestInfo, scroll?: string) {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    for (const theme of THEMES) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      if (scroll) await page.locator(scroll).scrollIntoViewIfNeeded();
      await settle(page);
      const file = join(
        SCREENS,
        "portable-passwords",
        `${name}-${size.width}x${size.height}-${theme}.png`
      );
      await page.screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`${name} ${size.width}x${size.height} (${theme})`, {
        path: file,
        contentType: "image/png",
      });
    }
  }
}

test("portable chooser pre-selects Master password and notes the system store stays", async ({
  page,
}, testInfo) => {
  await boot(page, { portable: true, credentialStore: { mode: "none", status: "unavailable" } });
  await openChooser(page);

  await expect(
    page.locator(id("credential-storage-chooser-option-master_password"))
  ).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(id("credential-storage-chooser-option-os_keychain"))).toHaveAttribute(
    "aria-checked",
    "false"
  );
  await expect(
    page.locator(id("credential-storage-chooser-option-master_password-badge"))
  ).toHaveText("Recommended");
  await expect(page.locator(id("credential-storage-chooser-option-os_keychain-badge"))).toHaveCount(
    0
  );
  const note = page.locator(id("credential-storage-chooser-option-os_keychain-note"));
  await expect(note).toBeVisible();
  await expect(note).toHaveText(NOTE);
  await expect(page.locator(CHOOSER)).toContainText("Windows Credential Manager");
  await expect(page.locator(CHOOSER)).not.toContainText(/OS keychain/i);
  // The note stays inside its card at both sizes.
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await settle(page);
    const card = await page
      .locator(id("credential-storage-chooser-option-os_keychain"))
      .boundingBox();
    const noteBox = await note.boundingBox();
    expect(card && noteBox).toBeTruthy();
    expect(noteBox!.x + noteBox!.width).toBeLessThanOrEqual(card!.x + card!.width);
    expect(noteBox!.y + noteBox!.height).toBeLessThanOrEqual(card!.y + card!.height);
  }
  await shoot(page, "chooser-portable", testInfo);
});

test("installed chooser keeps the system store pre-selected, with no note", async ({
  page,
}, testInfo) => {
  await boot(page, { credentialStore: { mode: "none", status: "unavailable" } });
  await openChooser(page);

  await expect(page.locator(id("credential-storage-chooser-option-os_keychain"))).toHaveAttribute(
    "aria-checked",
    "true"
  );
  await expect(page.locator(id("credential-storage-chooser-option-os_keychain-badge"))).toHaveText(
    "Recommended"
  );
  await expect(page.locator(id("credential-storage-chooser-option-os_keychain-note"))).toHaveCount(
    0
  );
  await shoot(page, "chooser-installed", testInfo);
});

test("portable Passwords page on the system store warns and offers Master password", async ({
  page,
}, testInfo) => {
  await boot(page, {
    portable: true,
    credentialStore: { mode: "os_keychain", status: "unlocked" },
  });
  await openPasswords(page);

  const notice = page.locator(NOTICE);
  await expect(notice).toBeVisible();
  await expect(notice).toContainText(
    "its passwords are in Windows Credential Manager, so they stay on this computer"
  );
  await expect(notice).not.toContainText(/keychain/i);
  await expect(page.locator(id("portable-system-store-use-master-password"))).toHaveText(
    "Use Master password instead"
  );
  await shoot(page, "passwords-portable", testInfo, NOTICE);
});

test("installed Passwords page on the system store shows no portable warning", async ({ page }) => {
  await boot(page, { credentialStore: { mode: "os_keychain", status: "unlocked" } });
  await openPasswords(page);

  await expect(page.locator(NOTICE)).toHaveCount(0);
  await expect(page.locator(id("storage-mode-os-keychain-note"))).toHaveCount(0);
});
