/**
 * #7172: the update popup and the restore-safety notice are F6 regions.
 *
 * - The update popup appears without taking focus and is announced politely
 *   through the app announcer; F6 from the activity bar reaches it on its main
 *   action (screenshotted with the focus ring), and Escape closes it and puts
 *   focus back where it came from.
 * - The restore-safety notice is reached the same way, on its first action.
 *
 * Dark and Light, to `screens/notice-keyboard/`.
 *
 * - An action toast (#8590) is reached the same way, on its action; Escape
 *   puts focus back, and the stack's name writes its hotkey as the app does.
 *
 * The activity bar, where the F6 cycle starts, is one Tab stop (#8594): the
 * arrow keys move inside it and Tab goes straight on to the sidebar.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

// This spec shows a failure toast on purpose: it focuses the Retry button of a failure toast (#10070).
test.use({ failureToastInShots: true });

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = ["dark", "light"] as const;
const id = (testId: string) => `[data-testid="${testId}"]`;
const POPUP = id("update-notification");
const NOTICE = id("restore-safety-notice");

const RELEASE_APP_INFO = { version: "0.1.0", gitHash: "visual", isDev: false, buildBranch: "main" };
const SECURITY_UPDATE = {
  available: true,
  latestVersion: "0.2.0",
  releaseUrl: "https://github.com/armaxri/termiHub/releases/tag/v0.2.0",
  releaseNotes: "- Fixes a host-key check",
  isSecurity: true,
  channel: "stable",
  outcome: "updateAvailable",
  installMethod: "releasePage",
};
const RESTORED = {
  kind: "restored",
  record: {
    id: "6f1c9d2e-0000-4000-8000-000000007172",
    fileName: "termihub-before-restore-2026-12-09-120000-6f1c9d2e.json",
    createdAt: "2026-12-09T12:00:00Z",
    source: "termihub-backup-old-laptop.json",
    sections: ["Connections", "Settings"],
    credentials: false,
  },
  folder: "/Users/me/Library/Application Support/termiHub/restore-safety",
  path: "/Users/me/Library/Application Support/termiHub/restore-safety/x.json",
  expiresAt: "2027-01-06T12:00:00Z",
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
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    { populated: true, ...scenario }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
}

/** Press F6 from the activity bar until focus is inside `region` (at most 8 times). */
async function f6Into(page: Page, region: Locator): Promise<void> {
  await page.locator("nav.activity-bar button").first().focus();
  for (let i = 0; i < 8; i++) {
    // Remember where focus was before each press: Escape returns it there.
    await page.evaluate(() => {
      (window as unknown as { __prevFocus: Element | null }).__prevFocus = document.activeElement;
    });
    await page.keyboard.press("F6");
    if (await region.evaluate((el) => el.contains(document.activeElement))) return;
  }
  throw new Error("F6 never reached the region");
}

async function shoot(page: Page, target: Locator, name: string): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "notice-keyboard", `${name}-${theme}.png`);
    await target.screenshot({ path: file, animations: "disabled" });
    await test.info().attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
  }
}

test("F6 reaches the security update popup; Escape closes it and returns focus", async ({
  page,
}) => {
  await boot(page, {
    answers: { get_app_info: RELEASE_APP_INFO, check_for_updates: SECURITY_UPDATE },
  });
  const start = page.locator("nav.activity-bar button").first();
  await start.focus();
  await page.evaluate(() => window.__visual.store.getState().checkForUpdates(true));
  const popup = page.locator(POPUP);
  await expect(popup).toBeVisible();
  await expect(popup).toHaveAttribute("role", "region");
  await expect(popup).toHaveAccessibleName("Security update: termiHub v0.2.0");
  // It did not take focus when it appeared.
  await expect(start).toBeFocused();
  // It was announced, politely, with the key that reaches it.
  await expect(page.locator(id("app-announcer-polite"))).toContainText(
    /Security update: termiHub v0\.2\.0 is available\..*F6 to reach it\./
  );

  await f6Into(page, popup);
  await expect(page.locator(id("update-notification-open-downloads"))).toBeFocused();
  await shoot(page, popup, "update-popup-focused");

  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  // Focus is back on the control it left to enter the popup.
  expect(
    await page.evaluate(
      () =>
        document.activeElement !== document.body &&
        document.activeElement === (window as unknown as { __prevFocus: Element }).__prevFocus
    )
  ).toBe(true);
});

test("F6 reaches the restore-safety notice", async ({ page }) => {
  await boot(page, { answers: { get_restore_safety_notice: RESTORED } });
  const notice = page.locator(NOTICE);
  await notice.waitFor();
  await expect(notice).toHaveAttribute("role", "region");
  await expect(notice).toHaveAccessibleName("Backup restored");

  await f6Into(page, notice);
  // F6 lands on the primary action, Undo restore (#7524).
  await expect(page.locator(id("restore-safety-undo"))).toBeFocused();
  await shoot(page, notice, "restore-notice-focused");
});

test("the activity bar is one Tab stop; the arrows move inside it (#8594)", async ({ page }) => {
  await boot(page, {});
  const bar = page.locator("nav.activity-bar");
  const active = page.locator(id("activity-bar-connections"));
  // F6 from the sidebar backwards lands on the active item, the bar's one Tab stop.
  await page.locator(id("sidebar")).locator("button").first().focus();
  await page.keyboard.press("Shift+F6");
  await expect(active).toBeFocused();
  await expect(bar.locator('[tabindex="0"]')).toHaveCount(1);

  // Down moves to the next item, Home back to the first.
  await page.keyboard.press("ArrowDown");
  await expect(bar.locator(".activity-bar__item").nth(1)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(active).toBeFocused();

  // Tab leaves the bar in one press, and Shift+Tab comes back to the active item.
  await page.keyboard.press("Tab");
  expect(
    await page.locator(id("sidebar")).evaluate((el) => el.contains(document.activeElement))
  ).toBe(true);
  await page.keyboard.press("Shift+Tab");
  await expect(active).toBeFocused();

  // The window has one h1, naming the app and the active view.
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator("h1")).toHaveText("termiHub, Connections");
});

test("F6 reaches an action toast's button; Escape returns focus (#8590)", async ({ page }) => {
  await boot(page, {});
  await page.evaluate(async () => {
    const { toast } = await import("/app/src/components/ui/Toast/toast.ts");
    toast.error("Could not connect to “prod-db”", {
      description: "Connection refused.",
      action: { label: "Retry", onClick: () => {} },
    });
  });
  const stack = page.locator(id("toast-region"));
  const retry = page.locator("[data-sonner-toast] [data-action]");
  await expect(retry).toBeVisible();
  // The stack's name writes the hotkey as the app does, never sonner's raw chord.
  const name = await stack.locator("section[aria-live]").getAttribute("aria-label");
  expect(name).toMatch(/^Notifications \((Ctrl\+Shift\+F8|Cmd\+Alt\+T)\)$/);
  expect(name).not.toMatch(/ctrl\+shift\+F8|meta\+alt\+T/);
  // The toast is followed by the toast hotkey, which reaches it from anywhere (#9025).
  await expect(page.locator(id("app-announcer-polite"))).toContainText(
    /(Ctrl\+Shift\+F8|Cmd\+(Alt|Option)\+T) to reach it\./
  );

  await f6Into(page, stack);
  await expect(retry).toBeFocused();
  // The wrapper has no box of its own (sonner positions the list), so shoot the toast.
  await shoot(page, page.locator("[data-sonner-toast]").first(), "toast-focused");

  await page.keyboard.press("Escape");
  expect(
    await page.evaluate(
      () =>
        document.activeElement !== document.body &&
        document.activeElement === (window as unknown as { __prevFocus: Element }).__prevFocus
    )
  ).toBe(true);
  // The toast stays; only focus moved.
  await expect(retry).toBeVisible();

  // F6 from the toast moves on instead of being pulled back to where it came from.
  await f6Into(page, stack);
  await page.keyboard.press("F6");
  expect(await stack.evaluate((el) => el.contains(document.activeElement))).toBe(false);
  expect(
    await page.locator("footer.status-bar").evaluate((el) => el.contains(document.activeElement))
  ).toBe(true);
});
