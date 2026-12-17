/**
 * Selected rows, the active tab and the active view under the OS forced-colours
 * modes (#7176): Windows contrast themes replace background colours and drop
 * box-shadow, so states drawn only with those vanish. Chromium's forced-colours
 * emulation applies the same adjustment, so each check reads what the browser
 * resolved (a selected row's outline, the active tab's top border, the activity
 * bar's indicator) and compares it with an unselected or inactive neighbour. The
 * captures land in screens/forced-colors/ for human review, in dark and light.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS, THEMES } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "forced-colors");

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.emulateMedia({ forcedColors: "active", colorScheme: theme as "dark" | "light" });
  await page.addInitScript((t) => {
    window.__VISUAL_SCENARIO__ = {
      terminal: true,
      fileListing: true,
      settingsOverrides: { theme: t },
    };
  }, theme);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

async function shoot(
  target: { screenshot(o: { path: string; animations: "disabled" }): Promise<unknown> },
  name: string,
  theme: string,
  testInfo: { attach(n: string, o: { path: string; contentType: string }): Promise<void> }
): Promise<void> {
  const file = join(DIR, `${theme}-${name}.png`);
  await target.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
}

/** Open a local terminal tab titled `title` on the visual session. */
async function addTerminalTab(page: Page, title: string): Promise<string> {
  return page.evaluate(
    (t) =>
      window.__visual.store
        .getState()
        .addTab(t, "local", { type: "local", config: {} }, { contentType: "terminal" }) as string,
    title
  );
}

/** The system colour `name` as the browser resolves it under forced colours. */
async function systemColor(page: Page, name: string): Promise<string> {
  return page.evaluate((n) => {
    const probe = document.createElement("div");
    probe.style.color = n;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  }, name);
}

for (const theme of THEMES) {
  test.describe(`forced colours (${theme})`, () => {
    test("the media query matches", async ({ page }) => {
      await boot(page, theme);
      expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
    });

    test("a selected connection row is outlined in the system highlight", async ({
      page,
    }, testInfo) => {
      await boot(page, theme);
      const rows = page.locator(".connection-tree__item");
      await rows.first().waitFor();
      // A multi-selection: the case where a user must see what they act on.
      await page.getByRole("treeitem", { name: "Build Box" }).click();
      await page.getByRole("treeitem", { name: "Scratch" }).click({ modifiers: ["ControlOrMeta"] });
      const selected = page.locator(".connection-tree__item--selected");
      await expect(selected).toHaveCount(2);
      // Take focus off the rows, so the capture shows selection, not the focus ring.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await settle(page);
      const highlight = await systemColor(page, "Highlight");
      const outlines = await selected.evaluateAll((els) =>
        els.map((el) => ({
          width: getComputedStyle(el).outlineWidth,
          style: getComputedStyle(el).outlineStyle,
          color: getComputedStyle(el).outlineColor,
        }))
      );
      for (const o of outlines)
        expect(o).toEqual({ width: "2px", style: "solid", color: highlight });
      const unselected = await page
        .getByRole("treeitem", { name: "Work" })
        .evaluate((el) => getComputedStyle(el).outlineStyle);
      expect(unselected).toBe("none");
      await shoot(page.locator("[data-testid=sidebar]"), "connection-tree", theme, testInfo);
    });

    test("a selected file browser row is outlined in the system highlight", async ({
      page,
    }, testInfo) => {
      await boot(page, theme);
      await addTerminalTab(page, "Shell");
      await page.evaluate(() => {
        const state = window.__visual.store.getState() as unknown as {
          sidebarView: string;
          sidebarCollapsed: boolean;
          setSidebarView(view: string): void;
        };
        if (state.sidebarView !== "files" || state.sidebarCollapsed) state.setSidebarView("files");
      });
      const notes = page.locator("[data-testid='file-row-notes.md']");
      await notes.waitFor();
      await notes.click();
      const selected = page.locator(".file-browser__row-wrapper.ui-row--selected");
      await expect(selected).toHaveCount(1);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await settle(page);
      const highlight = await systemColor(page, "Highlight");
      const outline = await selected.evaluate((el) => ({
        width: getComputedStyle(el).outlineWidth,
        color: getComputedStyle(el).outlineColor,
      }));
      expect(outline).toEqual({ width: "2px", color: highlight });
      await shoot(page.locator("[data-testid=sidebar]"), "file-browser", theme, testInfo);
    });

    test("the active tab's top border is the system highlight", async ({ page }, testInfo) => {
      await boot(page, theme);
      await addTerminalTab(page, "build-server");
      await addTerminalTab(page, "prod-db");
      await addTerminalTab(page, "staging-web");
      const bar = page.locator("[data-testid=tab-bar]");
      await expect(bar.locator("[role=tab]")).toHaveCount(3);
      const active = bar.locator(".tab--active");
      await expect(active).toContainText("staging-web");
      // Focus the strip's group the way a click does, without moving the
      // keyboard focus ring onto a tab.
      await active.click();
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await settle(page);
      const highlight = await systemColor(page, "Highlight");
      const canvasText = await systemColor(page, "CanvasText");
      const borders = await bar.evaluate((el) => {
        const tabs = Array.from(el.querySelectorAll("[role=tab]"));
        const act = el.querySelector(".tab--active")!;
        const inactive = tabs.find((t) => t !== act)!;
        return {
          focused: el.classList.contains("tab-bar--focused"),
          active: getComputedStyle(act).borderTopColor,
          activeWidth: getComputedStyle(act).borderTopWidth,
          inactive: getComputedStyle(inactive).borderTopColor,
          inactiveWidth: getComputedStyle(inactive).borderTopWidth,
        };
      });
      expect(borders.active).toBe(borders.focused ? highlight : canvasText);
      expect(borders.activeWidth).toBe("2px");
      // The layout is the same: every tab keeps its 2px top border, only the
      // active one is coloured.
      expect(borders.inactiveWidth).toBe("2px");
      expect(borders.inactive).not.toBe(borders.active);
      await shoot(bar, "tab-strip", theme, testInfo);
    });

    test("the active activity-bar view keeps a highlight indicator", async ({ page }, testInfo) => {
      await boot(page, theme);
      const activityBar = page.locator("[data-testid=activity-bar]");
      const indicator = activityBar.locator(".activity-bar__indicator");
      await expect(indicator).toHaveCount(1);
      const highlight = await systemColor(page, "Highlight");
      const { bg, inActive } = await indicator.evaluate((el) => ({
        bg: getComputedStyle(el).backgroundColor,
        inActive: el.closest(".activity-bar__item--active") !== null,
      }));
      expect(inActive).toBe(true);
      expect(bg).toBe(highlight);
      await shoot(activityBar, "activity-bar", theme, testInfo);
    });
  });
}
