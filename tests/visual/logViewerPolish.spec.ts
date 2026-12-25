/**
 * Log Viewer polish (#7019) at 800x600 and 1280x800, dark and light: the
 * aligned target column (stacked above the message in a narrow panel), the
 * scope-aware Copy/Save labels, the "hidden by filters" empty state, the
 * search's highlighted hits and its no-match state (#8574), the cap
 * notice with Open log folder, and the Clear confirmation. All log data is
 * made up.
 *
 * Screenshots land in screens/log-viewer-polish/ for human review.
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

const DIR = join(SCREENS, "log-viewer-polish");
const VIEWPORTS = [
  { name: "800x600", width: 800, height: 600 },
  { name: "1280x800", width: 1280, height: 800 },
] as const;
const THEMES = ["dark", "light"] as const;

const LEVELS = ["ERROR", "WARN", "INFO", "DEBUG"];
const TARGETS = [
  "termihub::session::manager",
  "termihub::ssh",
  "frontend::log_viewer",
  "termihub_core::backends::local_shell",
];

/** Made-up log lines: varied targets, one multi-line "stack trace". */
function madeUpLogs(count: number): unknown[] {
  return Array.from({ length: count }, (_, i) => ({
    timestamp: `2026-12-08T10:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
    level: LEVELS[i % LEVELS.length],
    target: TARGETS[i % TARGETS.length],
    message:
      i % 7 === 3
        ? `demo task ${i} failed: connection refused by example-host\n  at step one (demo.rs:12)\n  at step two (demo.rs:34)`
        : `demo event ${i}: made-up message that is long enough to wrap in a narrow window so the alignment of continuation lines shows`,
  }));
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function openLogViewer(
  page: Page,
  viewport: { width: number; height: number },
  theme: string,
  count: number
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.addInitScript((logs) => {
    window.__VISUAL_LOGS__ = logs;
  }, madeUpLogs(count));
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => {
    window.__visual.applyTheme(t);
    void window.__visual.store.getState().openLogViewerTab();
  }, theme);
  await page.locator(".log-viewer:not(.log-viewer--hidden) .log-viewer__toolbar").waitFor();
  await settle(page);
}

for (const vp of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`Log Viewer rows, labels and empty state at ${vp.name} ${theme} (#7019)`, async ({
      page,
    }) => {
      await openLogViewer(page, vp, theme, 44);
      // The harness's own frontend log lines join the 44 made-up ones.
      await expect(page.locator(".log-viewer__entry").first()).toBeVisible();
      const total = await page.locator(".log-viewer__entry").count();
      expect(total).toBeGreaterThanOrEqual(44);
      await expect(page.locator("[data-testid=log-viewer-count]")).toHaveText(`${total} entries`);
      await expect(page.locator("[data-testid=log-viewer-count]")).toBeInViewport();

      // Every row's message starts at the same x.
      const xs = await page
        .locator(".log-viewer__message")
        .evaluateAll((els) =>
          els.slice(0, 12).map((el) => Math.round(el.getBoundingClientRect().x))
        );
      expect(new Set(xs).size, `message columns ${xs.join(",")}`).toBe(1);
      await page.screenshot({ path: join(DIR, `${vp.name}-${theme}-rows.png`) });

      // A filter renames copy/save to the shown entries.
      await page.locator("[data-testid=log-viewer-level-debug]").click();
      await expect(page.locator("[data-testid=log-viewer-level-debug]")).toHaveAttribute(
        "aria-pressed",
        "false"
      );
      const shown = await page.locator(".log-viewer__entry").count();
      expect(shown).toBeLessThan(total);
      await expect(page.locator("[data-testid=log-viewer-copy]")).toHaveAttribute(
        "aria-label",
        `Copy shown entries (${shown})`
      );
      await page.locator(".log-viewer__entry").first().click({ button: "right" });
      await expect(
        page.locator("[role=menuitem]", { hasText: `Save shown entries (${shown})…` })
      ).toBeVisible();
      await settle(page);
      await page.screenshot({ path: join(DIR, `${vp.name}-${theme}-filtered-menu.png`) });
      await page.keyboard.press("Escape");

      // Everything filtered out explains itself.
      for (const level of ["error", "warn", "info"]) {
        await page.locator(`[data-testid=log-viewer-level-${level}]`).click();
      }
      const empty = page.locator("[data-testid=log-viewer-filtered-empty]");
      await expect(empty).toContainText(`${total} entries hidden by the current filters`);
      await settle(page);
      await page.screenshot({ path: join(DIR, `${vp.name}-${theme}-filtered-empty.png`) });
      await empty.getByRole("button", { name: "Show all levels", exact: true }).click();
      await expect(page.locator(".log-viewer__entry")).toHaveCount(total);

      // A search highlights its hits; one that matches nothing names the
      // query, and Clear search is its own way back (#8574).
      const search = page.locator("[data-testid=log-viewer-search]");
      await search.fill("refused");
      await expect(page.locator(".log-viewer__message mark.search-match").first()).toHaveText(
        "refused"
      );
      await settle(page);
      await page.screenshot({ path: join(DIR, `${vp.name}-${theme}-search-hits.png`) });
      await search.fill("no-such-token");
      const noMatch = page.locator("[data-testid=log-viewer-no-match]");
      await expect(noMatch).toContainText("No log entries match “no-such-token”.");
      await settle(page);
      await page.screenshot({ path: join(DIR, `${vp.name}-${theme}-search-no-match.png`) });
      await page.locator("[data-testid=log-viewer-no-match-clear]").click();
      await expect(search).toHaveValue("");
      await expect(page.locator(".log-viewer__entry")).toHaveCount(total);

      // Cmd/Ctrl+F from anywhere in the viewer lands in the search.
      await page.locator("[data-testid=log-viewer-level-info]").focus();
      // The "Desktop Chrome" device reports a Windows user agent, so the app
      // takes Ctrl as its modifier whatever the host is.
      await page.keyboard.press("Control+f");
      await expect(search).toBeFocused();

      // Clear asks first.
      await page.locator("[data-testid=log-viewer-clear]").click();
      await expect(page.locator('[role="alertdialog"]')).toContainText(
        `Clear ${total} entries from this view? They are still in the log file.`
      );
      await settle(page);
      await page.screenshot({ path: join(DIR, `${vp.name}-${theme}-clear-confirm.png`) });
      await page.locator("[data-testid=log-viewer-clear-cancel]").click();
      await expect(page.locator(".log-viewer__entry")).toHaveCount(total);
    });
  }

  test(`Log Viewer cap notice at ${vp.name} (#7019)`, async ({ page }) => {
    await openLogViewer(page, vp, "dark", 2001);
    const notice = page.locator("[data-testid=log-viewer-cap-notice]");
    await expect(notice).toContainText("Showing the latest 2000 entries.");
    await expect(page.locator("[data-testid=log-viewer-open-log-folder]")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: join(DIR, `${vp.name}-dark-cap-notice.png`) });
  });
}
