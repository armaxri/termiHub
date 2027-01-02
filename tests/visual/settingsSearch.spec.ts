/**
 * Settings search (#7139), checked in the rendered app at 1280×800:
 *
 * - a query of several words finds a setting whose words are spread over its
 *   label and keywords ("dark theme" → Theme);
 * - a shortcut action's name lists it as a result, and choosing it opens
 *   Settings ▸ Keyboard with focus on its row (#8913);
 * - a search that finds nothing offers only ways on that list something: the
 *   command palette, search typed in, when it finds something (#9223), a
 *   host's Connect and Save as new, and Clear search (#10101), at 800×600;
 * - results come best match first, with only the matching rows (#8404);
 * - the Changed chip runs the "changed" filter, and a page with a changed
 *   setting offers "Reset this page" (#8912).
 *
 * Screenshots land in screens/settings-search/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";
const SEARCH = `${SETTINGS_PANEL} .settings-search input`;
const OUT = join(SCREENS, "settings-search");

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function openSettings(page: Page): Promise<void> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    void window.__visual.store.getState().openSettingsTab();
  });
  await page.locator(SETTINGS_PANEL).waitFor();
  await settle(page);
}

test("several words find a setting in any order (#7139)", async ({ page }) => {
  await openSettings(page);
  await page.locator(SEARCH).fill("dark theme");
  await expect(page.locator("[data-testid=settings-result-path-appearance]")).toBeVisible();
  await expect(page.locator("[data-testid=settings-no-results]")).toHaveCount(0);
  await settle(page);
  await page.screenshot({ path: join(OUT, "dark-theme.png") });
});

test("a shortcut action is a result that opens Keyboard at its row (#7139, #8913)", async ({
  page,
}) => {
  await openSettings(page);
  await page.locator(SEARCH).fill("toggle sidebar");
  const result = page.locator("[data-testid=settings-shortcut-result-toggle-sidebar]");
  await expect(result).toBeVisible();
  await settle(page);
  await page.screenshot({ path: join(OUT, "shortcut-results.png") });

  await page.locator(SEARCH).fill("split");
  await expect(page.locator("[data-testid=settings-shortcut-result-split-right]")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: join(OUT, "shortcut-results-split.png") });

  await page.locator(SEARCH).fill("toggle sidebar");
  await result.click();
  await expect(page.locator("[data-testid=settings-nav-keyboard]")).toHaveAttribute(
    "aria-selected",
    "true"
  );
  // The whole table shows, scrolled to the action's row, which has focus.
  await expect(page.locator("[data-testid=keyboard-settings-search]")).toHaveValue("");
  await expect(page.locator("[data-testid=keybinding-row-toggle-sidebar]")).toBeInViewport();
  await expect(page.locator("[data-testid=keybinding-binding-toggle-sidebar]")).toBeFocused();
  await settle(page);
  await page.screenshot({ path: join(OUT, "keyboard-filtered.png") });
});

/** Park the pointer off every control, so no hover styles the shot. */
async function parkPointer(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
}

// The narrow window, where the no-results buttons must wrap (#10101).
test.describe("no results at 800×600 (#7139, #10101)", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("a search nothing else finds offers only Clear search", async ({ page }) => {
    await openSettings(page);
    await page.locator(SEARCH).fill("zzz nothing here");
    const empty = page.locator("[data-testid=settings-no-results]");
    await expect(empty).toBeVisible();
    await expect(page.locator("[data-testid=settings-no-results-clear]")).toBeVisible();
    // No hop to a screen that says nothing matches either.
    await expect(page.locator("[data-testid=settings-no-results-shortcuts]")).toHaveCount(0);
    await expect(page.locator("[data-testid=settings-no-results-palette]")).toHaveCount(0);
    await parkPointer(page);
    await settle(page);
    await page.screenshot({ path: join(OUT, "no-results.png") });

    await page.locator("[data-testid=settings-no-results-clear]").click();
    await expect(page.locator(SEARCH)).toHaveValue("");
    await expect(empty).toHaveCount(0);
  });

  test("the palette is offered, search typed in, when it finds something (#9223)", async ({
    page,
  }) => {
    await openSettings(page);
    await page.locator(SEARCH).fill("Build Box");
    const palette = page.locator("[data-testid=settings-no-results-palette]");
    await expect(palette).toHaveText("Search the command palette for “Build Box”");
    await parkPointer(page);
    await settle(page);
    await page.screenshot({ path: join(OUT, "no-results-palette.png") });

    await palette.click();
    await expect(page.locator("[data-testid=command-palette-input]")).toHaveValue("Build Box");
    // The palette lists what it found, never "No results match" again.
    await expect(page.locator("[data-testid=command-palette-empty]")).toHaveCount(0);
    await expect(page.locator("[data-testid=command-palette] [role=option]").first()).toBeVisible();
    await parkPointer(page);
    await settle(page);
    await page.screenshot({ path: join(OUT, "palette-from-no-results.png") });
  });

  test("a host gets the palette's Connect and Save as new", async ({ page }) => {
    await openSettings(page);
    await page.locator(SEARCH).fill("admin@db01.example.com");
    await expect(page.locator("[data-testid=settings-no-results-host-connect]")).toHaveText(
      "Connect to admin@db01.example.com"
    );
    await expect(page.locator("[data-testid=settings-no-results-host-save]")).toBeVisible();
    await expect(page.locator("[data-testid=settings-no-results-palette]")).toHaveCount(0);
    await parkPointer(page);
    await settle(page);
    await page.screenshot({ path: join(OUT, "no-results-host.png") });
  });
});

test("results come best match first, with only the matching rows (#8404)", async ({ page }) => {
  await openSettings(page);
  const firstResult = page.locator("[data-testid^='settings-result-path-']").first();
  const search = page.locator(SEARCH);

  await search.fill("advanced");
  await expect(firstResult).toHaveAttribute("data-testid", "settings-result-path-x-server");
  await settle(page);
  await page.screenshot({ path: join(OUT, "ranked-advanced.png") });

  await search.fill("reset");
  await expect(firstResult).toHaveAttribute("data-testid", "settings-result-path-backup");
  await expect(page.locator("[data-testid=backup-export-btn]")).toHaveCount(0);
  await settle(page);
  await page.screenshot({ path: join(OUT, "ranked-reset.png") });

  await search.fill("host key");
  await expect(firstResult).toHaveAttribute("data-testid", "settings-result-path-trusted-hosts");
  await expect(page.locator("[data-testid=backup-export-btn]")).toHaveCount(0);
  await settle(page);
  await page.screenshot({ path: join(OUT, "ranked-host-key.png") });

  await search.fill("about");
  await expect(firstResult).toHaveAttribute("data-testid", "settings-result-path-updates");
  await expect(page.locator("[data-testid=settings-open-about]")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: join(OUT, "ranked-about.png") });
});

test("broad words open on the page they name, with only their rows (#8451)", async ({ page }) => {
  await openSettings(page);
  const firstResult = page.locator("[data-testid^='settings-result-path-']").first();
  const search = page.locator(SEARCH);
  const count = (testId: string) => page.locator(`[data-testid=${testId}]`);

  await search.fill("update");
  await expect(firstResult).toHaveAttribute("data-testid", "settings-result-path-updates");
  await expect(count("settings-result-path-shell-integration")).toHaveCount(0);
  await expect(count("settings-plugin-catalog")).toHaveCount(0);
  await settle(page);
  await page.screenshot({ path: join(OUT, "ranked-update.png") });

  await search.fill("password");
  await expect(firstResult).toHaveAttribute("data-testid", "settings-result-path-security");
  await expect(count("stored-data-passwords")).toBeVisible();
  for (const row of [
    "stored-data-location",
    "stored-data-session-history",
    "stored-data-network-history",
    "stored-data-skipped-update",
  ]) {
    await expect(count(row)).toHaveCount(0);
  }
  await settle(page);
  await page.screenshot({ path: join(OUT, "ranked-password.png") });

  await search.fill("clear");
  await expect(firstResult).toHaveAttribute("data-testid", "settings-result-path-backup");
  await expect(count("stored-data-reset-settings")).toHaveCount(0);
  await settle(page);
  await page.screenshot({ path: join(OUT, "ranked-clear.png") });

  await search.fill("reset");
  await expect(firstResult).toHaveAttribute("data-testid", "settings-result-path-backup");
  await expect(count("settings-keyboard-shortcuts-link")).toBeVisible();
  await expect(page.locator("[data-testid^='keybinding-row-']")).toHaveCount(0);
  await settle(page);
  await page.screenshot({ path: join(OUT, "ranked-reset-shortcuts.png") });
});

test("the Changed chip and Reset this page (#8912)", async ({ page }) => {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { settingsOverrides: { combineEmoji: true } };
  });
  await openSettings(page);
  const chip = page.locator("[data-testid=settings-changed-chip]");
  const pageReset = page.locator("[data-testid=settings-page-reset]");
  await expect(chip).toHaveAttribute("aria-pressed", "false");
  await expect(chip).toHaveText(/^Changed · [1-9]\d*$/);

  await page.locator("[data-testid=settings-nav-terminal]").click();
  await expect(pageReset).toHaveText("Reset this page (1 changed)");
  await settle(page);
  await page.screenshot({ path: join(OUT, "changed-chip-off.png") });

  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(SEARCH)).toHaveValue("changed");
  await expect(page.locator("[data-testid=settings-terminal-combine-emoji]")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: join(OUT, "changed-chip-on.png") });

  // The harness backend serves a fixed settings document, so the reset itself
  // is checked by the unit tests (SettingsPanel.changedReset.test.tsx).
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(SEARCH)).toHaveValue("");
  await expect(pageReset).toBeVisible();
});
