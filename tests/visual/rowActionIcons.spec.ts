/**
 * #8177: a row's action slot (Connect, Start, Attach, Run, Pause, Stop,
 * Switch on/off) draws its glyph at one size on every sidebar row, so moving
 * from a stopped row to a running one never changes the glyph's size in the
 * same spot. The populated scenario has running and stopped tunnels and
 * services, a running and a paused monitor, and connections, workspaces and
 * automations. Each view's rows are read with their actions revealed.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts
 * rowActionIcons --workers=1`. The shots land in
 * `test-results/screens/row-action-icons/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "row-action-icons");

const SCENARIO: VisualScenario = { populated: true };

/** The views whose rows carry an action slot. */
const VIEWS = ["connections", "workspaces", "automations", "services", "network-tools"];

/** The glyph size the shared `ROW_ACTION_ICON_SIZE` (`ICON_SIZE.sm`) draws. */
const ROW_ACTION_ICON_PX = 14;

async function showView(page: Page, view: string): Promise<void> {
  await page.evaluate((v) => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== v || state.sidebarCollapsed) state.setSidebarView(v);
  }, view);
  await page.locator("[data-testid=sidebar] .sidebar-toolbar").first().waitFor();
  await page.waitForTimeout(300);
}

/** Each action-slot glyph in the sidebar: its row's test id and its drawn width. */
async function readActionGlyphs(page: Page): Promise<{ id: string; px: number }[]> {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll<SVGSVGElement>(
        "[data-testid=sidebar] :is(.connection-tree__connect, .connection-tree__persistent-actions) svg"
      )
    )
      .filter((svg) => svg.getBoundingClientRect().width > 0)
      .map((svg) => ({
        id:
          svg.closest("[data-testid]")?.getAttribute("data-testid") ??
          svg.getAttribute("class") ??
          "?",
        px: Math.round(svg.getBoundingClientRect().width),
      }))
  );
}

test("every row action-slot glyph draws at one size (#8177)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
  // Reveal every row's actions at once, as a hover reveals one row's.
  await page.addStyleTag({ content: ".ui-row-actions { opacity: 1 !important; }" });

  const glyphs: { view: string; id: string; px: number }[] = [];
  for (const view of VIEWS) {
    await showView(page, view);
    await page
      .locator("[data-testid=sidebar]")
      .screenshot({ path: join(DIR, `${view}-actions.png`) });
    glyphs.push(...(await readActionGlyphs(page)).map((g) => ({ view, ...g })));
    // The first row's menu, for the icon of each item (one icon per action).
    const more = page.locator("[data-testid=sidebar] .connection-tree__more").first();
    if ((await more.count()) > 0) {
      await more.click({ force: true });
      await page.locator("[role=menu]").first().waitFor();
      await page.screenshot({ path: join(DIR, `${view}-rowmenu.png`) });
      await page.keyboard.press("Escape");
    }
  }

  // The scenario's rows have actions in every view but Workspaces' empty case.
  expect(glyphs.length).toBeGreaterThan(4);
  const off = glyphs.filter((g) => g.px !== ROW_ACTION_ICON_PX);
  expect(off).toEqual([]);
});
