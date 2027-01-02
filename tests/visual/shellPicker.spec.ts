/**
 * The local shell choices in the rendered app (#8845), at the minimum window
 * and the usual one: the tab bar's "+ ▾" menu, the Connections sidebar's
 * New ▾ ▸ New terminal, and Settings ▸ Default shell, each listing the same
 * shells (the detected ones, then the WSL distributions) with the same names.
 * With no shells found, both menus open to the same disabled row (#8979), and
 * the "▾" keeps the 24px target floor apart from "+". Both menus end with
 * "Choose default shell…", which opens Settings ▸ Default shell (#9035), and
 * the empty window's New terminal offers the same rows (#9035). A failed
 * detection and an unreadable WSL list each show a disabled row that says
 * what went wrong and how to retry (#10269).
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const id = (testId: string) => `[data-testid="${testId}"]`;

/** The route to the setting that ends every shell menu (#9035). */
const CHOOSE_DEFAULT_ROW = "Choose default shell…";

/** The rows every picker lists, in order, the platform default (Bash here) marked. */
const SHELL_ROWS = ["Bash (default)", "Zsh", "WSL: Ubuntu", "WSL: Debian", CHOOSE_DEFAULT_ROW];

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** The backend answers of a machine with two WSL distributions installed. */
const TWO_DISTROS = {
  list_wsl_distributions: { state: "listed", distros: ["Ubuntu", "Debian"] },
};

/** The backend answers of a machine where no shell and no WSL is found (#8979). */
const NO_SHELLS = {
  list_available_shells: [],
  list_wsl_distributions: { state: "noneInstalled" },
};

/** The one disabled row an empty shell list shows (#8979). */
const NO_SHELLS_ROW = ["No other shells found", CHOOSE_DEFAULT_ROW];

/** The backend rejections of a machine where the shells cannot be looked for (#10269). */
const DETECTION_FAILS = { list_available_shells: "The shell detection timed out." };

/** The backend answers of a machine whose WSL list cannot be read (#10269). */
const WSL_UNREADABLE = {
  list_wsl_distributions: { state: "unreadable", reason: "WSL isn't enabled." },
};

/**
 * Open the app with one terminal (or, with `terminal: false`, an empty window)
 * and the backend answering `answers`.
 */
async function boot(
  page: Page,
  answers: Record<string, unknown> = TWO_DISTROS,
  terminal = true,
  rejects: Record<string, unknown> = {}
): Promise<void> {
  await page.addInitScript(
    ({ scenarioAnswers, withTerminal, scenarioRejects }) => {
      window.__VISUAL_SCENARIO__ = {
        populated: true,
        terminal: withTerminal,
        answers: scenarioAnswers,
        rejects: scenarioRejects,
      };
    },
    { scenarioAnswers: answers, withTerminal: terminal, scenarioRejects: rejects }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
}

/** The visible text of each row of the open menu `menu`. */
async function rowTexts(page: Page, menu: string): Promise<string[]> {
  return page.locator(`${menu} [role="menuitem"]`).allInnerTexts();
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`shell picker at ${size}`, () => {
    test.use({ viewport });

    async function shot(page: Page, name: string): Promise<void> {
      await settle(page);
      const path = join(SCREENS, "shell-picker", `${name}-${size}.png`);
      await page.screenshot({ path });
      await test.info().attach(`${name} (${size})`, { path, contentType: "image/png" });
    }

    /** Audit `root`, check that it fits the window, and screenshot it. */
    async function check(page: Page, name: string, root: string): Promise<void> {
      await shot(page, name);
      const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
      expect.soft(issues, name).toEqual([]);
      const box = (await page.locator(root).boundingBox())!;
      expect.soft(box.x).toBeGreaterThanOrEqual(0);
      expect.soft(box.y).toBeGreaterThanOrEqual(0);
      expect.soft(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect.soft(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    }

    test("'+ ▾' lists the shells and opens a WSL distribution as a WSL tab", async ({ page }) => {
      await boot(page);
      await page.locator(id("terminal-view-new-terminal-menu")).click();
      const menu = id("terminal-view-new-terminal-menu-content");
      await expect(page.locator(menu)).toBeVisible();
      await expect.poll(() => rowTexts(page, menu)).toEqual(SHELL_ROWS);
      await check(page, "tab-bar-menu", menu);

      await page.locator(id("terminal-view-shell-wsl:Ubuntu")).click();
      await expect(page.locator('[role="tab"]', { hasText: "WSL: Ubuntu" })).toHaveCount(1);
      const type = await page.evaluate(() => {
        const state = window.__visual.store.getState() as unknown as {
          tabContent: Record<string, { title?: string; connectionType?: string }>;
        };
        return Object.values(state.tabContent).find((t) => t.title === "WSL: Ubuntu")
          ?.connectionType;
      });
      expect(type).toBe("wsl");
    });

    test("New ▾ ▸ New terminal lists the same shells", async ({ page }) => {
      await boot(page);
      await page.locator(id("connection-list-new-menu")).click();
      await page.locator(id("connection-list-new-terminal")).hover();
      const menu = id("connection-list-new-terminal-menu");
      await expect(page.locator(menu)).toBeVisible();
      await expect.poll(() => rowTexts(page, menu)).toEqual(SHELL_ROWS);
      await check(page, "sidebar-new-menu", menu);
    });

    test("'▾' is a 24px target set apart from '+' (#8979)", async ({ page }) => {
      await boot(page);
      const plus = (await page.locator(id("terminal-view-new-terminal")).boundingBox())!;
      const menu = (await page.locator(id("terminal-view-new-terminal-menu")).boundingBox())!;
      expect(menu.width).toBeGreaterThanOrEqual(24);
      expect(menu.height).toBeGreaterThanOrEqual(24);
      expect(menu.x).toBeGreaterThan(plus.x + plus.width);
      await expect(page.locator(id("terminal-view-new-terminal-divider"))).toBeVisible();
    });

    test("with no shells found, '+ ▾' says so in one disabled row (#8979)", async ({ page }) => {
      await boot(page, NO_SHELLS);
      await page.locator(id("terminal-view-new-terminal-menu")).click();
      const menu = id("terminal-view-new-terminal-menu-content");
      await expect(page.locator(menu)).toBeVisible();
      await expect.poll(() => rowTexts(page, menu)).toEqual(NO_SHELLS_ROW);
      await expect(page.locator(id("terminal-view-shell-empty"))).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      await check(page, "tab-bar-menu-empty", menu);
    });

    test("with no shells found, New ▾ ▸ New terminal shows the same row (#8979)", async ({
      page,
    }) => {
      await boot(page, NO_SHELLS);
      await page.locator(id("connection-list-new-menu")).click();
      await page.locator(id("connection-list-new-terminal")).hover();
      const menu = id("connection-list-new-terminal-menu");
      await expect(page.locator(menu)).toBeVisible();
      await expect.poll(() => rowTexts(page, menu)).toEqual(NO_SHELLS_ROW);
      await expect(page.locator(id("connection-list-new-shell-empty"))).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      await check(page, "sidebar-new-menu-empty", menu);
    });

    test("a failed detection says so with its reason, not 'none found' (#10269)", async ({
      page,
    }) => {
      await boot(page, {}, true, DETECTION_FAILS);
      await page.locator(id("terminal-view-new-terminal-menu")).click();
      const menu = id("terminal-view-new-terminal-menu-content");
      await expect(page.locator(menu)).toBeVisible();
      const failed = page.locator(id("terminal-view-shell-failed"));
      await expect(failed).toHaveAttribute("aria-disabled", "true");
      await expect(page.locator(id("terminal-view-shell-empty"))).toHaveCount(0);
      // The reason shows on keyboard focus, as on every greyed menu row.
      await page.keyboard.press("ArrowDown");
      await expect(failed).toBeFocused();
      await expect(failed).toContainText("Couldn't look for shells");
      await expect(failed).toContainText(
        "The shell detection timed out. Open the menu again to retry."
      );
      await check(page, "tab-bar-menu-failed", menu);
    });

    test("an unreadable WSL list says why in its row (#10269)", async ({ page }) => {
      await boot(page, WSL_UNREADABLE);
      await page.locator(id("terminal-view-new-terminal-menu")).click();
      const menu = id("terminal-view-new-terminal-menu-content");
      await expect(page.locator(menu)).toBeVisible();
      const row = page.locator(id("terminal-view-shell-wsl-unreadable"));
      await expect(row).toHaveAttribute("aria-disabled", "true");
      await row.focus();
      await expect(row).toContainText(
        "termiHub couldn't list your WSL distributions: WSL isn't enabled. " +
          "Check that WSL works (run wsl --status), then open the menu again."
      );
      await check(page, "tab-bar-menu-wsl-unreadable", menu);
    });

    test("Choose default shell… opens Settings ▸ Default shell, focused (#9035)", async ({
      page,
    }) => {
      await boot(page);
      await page.locator(id("terminal-view-new-terminal-menu")).click();
      await page.locator(id("terminal-view-shell-choose-default")).click();
      await expect(page.locator(id("settings-default-shell"))).toBeFocused();
    });

    test("the empty window's New terminal offers the same shells (#9035)", async ({ page }) => {
      await boot(page, TWO_DISTROS, false);
      await expect(page.locator(id("empty-window-new-terminal"))).toBeVisible();
      await page.locator(id("empty-window-new-terminal-menu")).click();
      const menu = id("empty-window-new-terminal-menu-content");
      await expect(page.locator(menu)).toBeVisible();
      await expect.poll(() => rowTexts(page, menu)).toEqual(SHELL_ROWS);
      await check(page, "empty-window-menu", menu);
    });

    test("Settings ▸ Default shell offers the WSL distributions", async ({ page }) => {
      await boot(page);
      await page.evaluate(() => {
        const state = window.__visual.store.getState() as unknown as {
          openSettingsTab(target: { category: string }): void;
        };
        state.openSettingsTab({ category: "general" });
      });
      await page.locator(id("settings-default-shell")).click();
      const options = page.locator('[role="option"]');
      await expect(options.filter({ hasText: "WSL: Ubuntu" })).toHaveCount(1);
      await expect(options.filter({ hasText: "WSL: Debian" })).toHaveCount(1);
      await check(page, "default-shell-select", '[role="listbox"]');
    });
  });
}
