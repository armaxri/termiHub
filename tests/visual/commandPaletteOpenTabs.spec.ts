/**
 * The command palette's open tabs (#7930), in the rendered app at the minimum
 * window and the usual one, in dark and light:
 *
 * - with nothing typed, "Open tabs" comes first and each row says where its
 *   tab is ("Group 1 · Right panel") and shows its status mark;
 * - a saved connection that already has a tab is listed once, as its
 *   connection's row (#9224): the top hit, it says "Go to open tab · …" and
 *   names Alt+Enter for another session;
 * - choosing a tab in another group brings it to the front.
 *
 * Screenshots land in screens/command-palette/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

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
const PALETTE = "[data-testid=command-palette]";
const id = (testId: string) => `[data-testid="${testId}"]`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
}

async function setPaletteOpen(page: Page, open: boolean): Promise<void> {
  await page.evaluate((o) => {
    window.__visual.store.getState().setCommandPaletteOpen(o);
  }, open);
}

/** The first saved connection in the palette: its id and name. */
async function firstConnection(page: Page): Promise<{ connId: string; name: string }> {
  await setPaletteOpen(page, true);
  const row = page.locator('[data-testid^="command-palette-item-connection:"]').first();
  await row.waitFor();
  const testId = (await row.getAttribute("data-testid"))!;
  const name = (await row.locator(".command-palette__label").innerText()).trim();
  await setPaletteOpen(page, false);
  return { connId: testId.replace("command-palette-item-connection:", ""), name };
}

/**
 * Two groups: the first split, with a tab of `connId` and "build-server" on
 * the left and "logs" on the right; "Lab" with "staging-db" and "prod-db",
 * the active group, on "prod-db".
 */
async function seedTabs(page: Page, connId: string, name: string): Promise<void> {
  await page.evaluate(
    ({ connId: conn, name: title }) => {
      const s = () => window.__visual.store.getState();
      const add = (tabTitle: string, connectionId?: string) =>
        s().addTab(
          tabTitle,
          "local",
          { type: "local", config: {} },
          { contentType: "terminal", ...(connectionId ? { connectionId } : {}) }
        );
      add(title, conn);
      add("build-server");
      s().splitPanel("horizontal");
      add("logs");
      s().addTabGroup("Lab");
      add("staging-db");
      add("prod-db");
    },
    { connId, name }
  );
  await settle(page);
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  for (const theme of ["dark", "light"]) {
    test.describe(`palette open tabs at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shoot(page: Page, name: string): Promise<void> {
        await settle(page);
        const path = join(SCREENS, "command-palette", `${name}--${size}--${theme}.png`);
        await page.screenshot({ path });
        await test.info().attach(`${name} (${size}, ${theme})`, { path, contentType: "image/png" });
      }

      async function audit(page: Page, name: string): Promise<void> {
        const issues = await page.evaluate(auditLayout, {
          root: PALETTE,
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues, name).toEqual([]);
      }

      test("open tabs lead the list and say where each tab is", async ({ page }) => {
        await boot(page, theme);
        const { connId, name } = await firstConnection(page);
        await seedTabs(page, connId, name);
        await setPaletteOpen(page, true);
        await expect(page.locator(".command-palette__section-label").first()).toHaveText(
          "Open tabs"
        );
        const logs = page.locator('[data-testid^="command-palette-item-tab:"]', {
          hasText: "logs",
        });
        await expect(logs).toContainText("Right panel");
        await audit(page, "open-tabs");
        await shoot(page, "open-tabs");

        // A connection that is open is listed once (#9224): its own row, the
        // top hit, goes to its tab and names Alt+Enter; its tab has no row.
        await page.locator(id("command-palette-input")).fill(name);
        const connRow = page.locator(id(`command-palette-item-connection:${connId}`));
        await expect(connRow).toContainText("Go to open tab");
        await expect(page.locator('[role="option"]').first()).toHaveAttribute(
          "data-testid",
          `command-palette-item-connection:${connId}`
        );
        await expect(connRow).toHaveAttribute("aria-selected", "true");
        await expect(
          page.locator('[data-testid^="command-palette-item-tab:"]', { hasText: name })
        ).toHaveCount(0);
        await expect(
          page.locator(id(`command-palette-another-connection:${connId}`))
        ).toBeVisible();
        await audit(page, "open-connection");
        await shoot(page, "open-connection");

        // Enter on the connection shows its tab in the other group.
        await page.keyboard.press("Enter");
        await expect(page.locator(PALETTE)).toBeHidden();
        await expect(page.locator(id("tab-bar")).first()).toContainText(name);
      });

      test("Go to tab lists only the open tabs", async ({ page }) => {
        await boot(page, theme);
        const { connId, name } = await firstConnection(page);
        await seedTabs(page, connId, name);
        await page.evaluate(() => window.__visual.store.getState().openGoToTab());
        await expect(page.locator(id("command-palette-picker"))).toContainText("Go to tab…");
        await page.locator(id("command-palette-input")).fill("db");
        // The tab the user is on comes after the equally good other tab and
        // is not highlighted (#8733).
        const options = page.locator('[role="option"]');
        await expect(options.first()).toContainText("staging-db");
        await expect(options.first()).toHaveAttribute("aria-selected", "true");
        await expect(options.nth(1)).toContainText("prod-db");
        await expect(options.nth(1)).toContainText("Current tab");
        await expect(page.locator(id("command-palette-picker-key"))).toHaveCount(0);
        await audit(page, "go-to-tab");
        await shoot(page, "go-to-tab");
      });
    });
  }
}
