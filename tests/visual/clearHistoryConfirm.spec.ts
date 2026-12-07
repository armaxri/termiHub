/**
 * Settings ▸ Sessions asks before clearing history (#6810): both "Clear all
 * history" and "Clear network tool history" open the same danger confirm as
 * their sidebar counterparts, naming what goes, and Cancel leaves the data.
 *
 * Screenshots land in screens/clear-history-confirm/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "clear-history-confirm");
const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function openSessionSettings(page: Page): Promise<void> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    const entry = (title: string, pinned: boolean) => ({
      dedupKey: `ssh:${title}:22`,
      title,
      connectionType: "ssh",
      config: { type: "ssh", config: { host: title, username: "admin", port: 22 } },
      firstUsed: 1000,
      lastUsed: 5000,
      useCount: 1,
      pinned,
      promoted: false,
    });
    const store = window.__visual.store as unknown as { setState(partial: unknown): void };
    store.setState({
      sessionHistory: [entry("prod-db", true), entry("staging", false), entry("build", false)],
    });
    void window.__visual.store.getState().openSettingsTab({ category: "sessions" });
  });
  await page.locator(SETTINGS_PANEL).waitFor();
  await expect(page.locator(".settings-panel__lazy-fallback")).toHaveCount(0);
  await page.locator("[data-testid=settings-clear-session-history]").waitFor();
  await settle(page);
}

test("Clear all history asks first and names the pinned entries (#6810)", async ({ page }) => {
  await openSessionSettings(page);
  await page.locator("[data-testid=settings-clear-session-history]").click();
  const dialog = page.locator('[role="alertdialog"]');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Clear session history?");
  await expect(dialog).toContainText(
    "Remove all 3 recorded sessions, including 1 pinned? This cannot be undone."
  );
  await expect(page.locator("[data-testid=clear-session-history-confirm]")).toHaveText(
    "Clear history"
  );
  await settle(page);
  await page.screenshot({ path: join(DIR, "session-history-confirm.png") });

  await page.locator("[data-testid=clear-session-history-cancel]").click();
  await expect(dialog).toHaveCount(0);
  const count = await page.evaluate(
    () => (window.__visual.store.getState().sessionHistory as unknown as unknown[]).length
  );
  expect(count, "Cancel leaves the history untouched").toBe(3);

  await page.locator("[data-testid=settings-clear-session-history]").click();
  await page.locator("[data-testid=clear-session-history-confirm]").click();
  await expect(page.locator("[data-testid=settings-clear-session-history-status]")).toHaveText(
    "Session history cleared"
  );
  await settle(page);
  await page.screenshot({ path: join(DIR, "session-history-cleared.png") });
});

test("Clear network tool history asks first (#6810)", async ({ page }) => {
  await openSessionSettings(page);
  await page.locator("[data-testid=settings-clear-network-tool-history]").click();
  const dialog = page.locator('[role="alertdialog"]');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Clear network tool history?");
  await expect(dialog).toContainText("check history of every HTTP monitor");
  await settle(page);
  await page.screenshot({ path: join(DIR, "network-tool-history-confirm.png") });

  await page.locator("[data-testid=settings-clear-network-tool-history-confirm-cancel]").click();
  await expect(dialog).toHaveCount(0);
});
