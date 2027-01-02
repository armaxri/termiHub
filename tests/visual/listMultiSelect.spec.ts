/**
 * Multi-select in the Automations, Workspaces (#9685) and Services (#9698) lists, in the rendered
 * app: Shift+click selects a range, the "N selected · Clear" line counts it,
 * every selected row is drawn selected, and a selected row's menu offers the
 * bulk "Move N to folder" and "Delete N …"; Services' also Start / Stop / Restart N
 * (#9818), and no menu opens on a lone line. Screenshots land in
 * screens/list-multi-select/ for human review, in the dark and light themes.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const SCENARIO: VisualScenario = { populated: true };
const id = (testId: string) => `[data-testid="${testId}"]`;

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string, view: string, firstRow: string): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.evaluate((v) => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== v) state.setSidebarView(v);
  }, view);
  await page.locator(id(firstRow)).waitFor();
  await settle(page);
}

async function shoot(page: Page, name: string, theme: string, testInfo: TestInfo) {
  const file = join(SCREENS, "list-multi-select", `${name}-${theme}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
}

const LISTS = [
  {
    view: "automations",
    rows: ["automation-item-m-1", "automation-item-wf-1"],
    prefix: "automation",
    nouns: "automations",
    folders: true,
    runs: false,
  },
  {
    view: "workspaces",
    rows: ["workspace-item-ws-1", "workspace-item-ws-2"],
    prefix: "workspace",
    nouns: "workspaces",
    folders: true,
    runs: false,
  },
  {
    // Within one group: the two tunnels. Without tunnel folders, no "Move to folder".
    view: "services",
    rows: ["tunnel-item-tun-db", "tunnel-item-tun-socks"],
    prefix: "service",
    nouns: "tunnels",
    folders: false,
    // Start / Stop / Restart N of the selection, first in its menu (#9818).
    runs: true,
  },
] as const;

for (const theme of ["dark", "light"] as const) {
  for (const list of LISTS) {
    test(`${list.view} select a range and offer the bulk menu (${theme})`, async ({
      page,
    }, testInfo) => {
      const [first, second] = list.rows;
      await boot(page, theme, list.view, first);
      await page.locator(id(first)).click();
      await page.locator(id(second)).click({ modifiers: ["Shift"] });
      await settle(page);
      await expect(page.locator(id(`${list.prefix}-selection-count`))).toContainText("2 selected");
      await expect(page.locator(id(first))).toHaveAttribute("aria-selected", "true");
      await expect(page.locator(id(second))).toHaveAttribute("aria-selected", "true");
      await parkPointer(page);
      await page.waitForTimeout(400);
      await shoot(page, `${list.view}-selected`, theme, testInfo);

      await page.locator(id(second)).click({ button: "right" });
      const menu = page.getByRole("menu");
      if (list.folders) await expect(menu).toContainText("Move 2 to folder");
      await expect(menu).toContainText(`Delete 2 ${list.nouns}…`);
      if (list.runs) {
        for (const run of ["start", "stop", "restart"]) {
          await expect(menu.locator(id(`tunnel-bulk-${run}`))).toBeVisible();
        }
      }
      // The menu opens on an item, never on a lone line (#9818).
      await expect(menu.locator('[role="menuitem"], [role="separator"]').first()).toHaveAttribute(
        "role",
        "menuitem"
      );
      await settle(page);
      await shoot(page, `${list.view}-bulk-menu`, theme, testInfo);
    });
  }
}

// After Clear no row is drawn selected (#10009), also the row last clicked and
// the one whose menu just closed (focus returns to it), as in Connections.
test.describe("cleared selection at 800x600", () => {
  test.use({ viewport: { width: 800, height: 600 } });
  for (const theme of ["dark", "light"] as const) {
    for (const list of LISTS) {
      test(`${list.view} draws no row selected after Clear (${theme})`, async ({
        page,
      }, testInfo) => {
        const [first, second] = list.rows;
        await boot(page, theme, list.view, first);
        await page.locator(id(first)).click();
        await page.locator(id(second)).click({ modifiers: ["Shift"] });
        await page.locator(id(second)).click({ button: "right" });
        await expect(page.getByRole("menu")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
        await page.locator(id(`${list.prefix}-selection-clear`)).click();
        await settle(page);
        await expect(page.locator(id(`${list.prefix}-selection-count`))).toHaveCount(0);
        await expect(page.locator('[aria-selected="true"]')).toHaveCount(0);
        await expect(page.locator(".ui-row--selected")).toHaveCount(0);
        await parkPointer(page);
        await page.waitForTimeout(400);
        await shoot(page, `${list.view}-cleared-800x600`, theme, testInfo);
      });
    }
  }
});

// A keyboard Clear puts focus back on the list's roving row, the row last on
// (#10019), never the activity bar. Services' Clear sits inside its tree and is
// pointer-only there (Escape on a row clears), so only the Tab-reachable lists.
test.describe("keyboard Clear at 800x600", () => {
  test.use({ viewport: { width: 800, height: 600 } });
  const LIST_IDS: Record<string, string> = {
    automations: "automation-list",
    workspaces: "workspace-list",
  };
  for (const list of LISTS.filter((l) => l.view in LIST_IDS)) {
    test(`${list.view} keyboard Clear focuses the last row`, async ({ page }) => {
      const [first, second] = list.rows;
      await boot(page, "dark", list.view, first);
      await page.locator(id(first)).click();
      await page.locator(id(second)).click({ modifiers: ["Shift"] });
      const clear = page.locator(id(`${list.prefix}-selection-clear`));
      await clear.focus();
      await page.keyboard.press("Enter");
      await settle(page);
      await expect(page.locator(id(`${list.prefix}-selection-count`))).toHaveCount(0);
      await expect(page.locator(id(second))).toBeFocused();
      const focused = await page.evaluate((listId) => {
        const el = document.activeElement;
        return {
          role: el?.getAttribute("role") ?? null,
          inList: !!el && !!document.querySelector(`[data-testid="${listId}"]`)?.contains(el),
          tabIndex: (el as HTMLElement | null)?.tabIndex ?? null,
        };
      }, LIST_IDS[list.view]);
      expect(focused).toEqual({ role: "treeitem", inList: true, tabIndex: 0 });
    });
  }
});

// The arrow keys only move focus (#10021), as in Connections: after Escape the
// next ArrowDown selects nothing, and the focused row shows its focus ring.
// Ctrl+Space then selects it.
test.describe("arrow keys move focus only at 800x600", () => {
  test.use({ viewport: { width: 800, height: 600 } });
  for (const theme of ["dark", "light"] as const) {
    for (const list of LISTS) {
      test(`${list.view} ArrowDown after Escape selects nothing (${theme})`, async ({
        page,
      }, testInfo) => {
        const [first] = list.rows;
        await boot(page, theme, list.view, first);
        await page.locator(id(first)).click();
        await expect(page.locator(id(first))).toHaveAttribute("aria-selected", "true");
        await page.keyboard.press("Escape");
        await page.keyboard.press("ArrowDown");
        await settle(page);
        await expect(page.locator(id(first))).not.toBeFocused();
        const focused = await page.evaluate(() => ({
          role: document.activeElement?.getAttribute("role") ?? null,
          selected: document.activeElement?.getAttribute("aria-selected") ?? null,
        }));
        expect(focused.role).toBe("treeitem");
        expect(focused.selected).not.toBe("true");
        await expect(page.locator('[aria-selected="true"]')).toHaveCount(0);
        await expect(page.locator(".ui-row--selected")).toHaveCount(0);
        await expect(page.locator(id(`${list.prefix}-selection-count`))).toHaveCount(0);
        await parkPointer(page);
        await page.waitForTimeout(400);
        await shoot(page, `${list.view}-arrow-focus-800x600`, theme, testInfo);

        await page.keyboard.press("Control+Space");
        await settle(page);
        await expect(page.locator('[aria-selected="true"]')).toHaveCount(1);
      });
    }
  }
});
