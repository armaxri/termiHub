/**
 * The Settings exports' picker (#8203) in the rendered app, at the minimum
 * window and the usual one, dark and light: the connection export with the
 * picker above the credentials choice, the automation export with an automation
 * that runs others (one of them left out), the workspace export, and the
 * settings export and import (#8987): settings titles and no passphrase by
 * default, and the theme export (#9198): every custom theme, the one in use
 * ticked.
 *
 * Screenshots land in screens/export-picker/ for human review.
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
const id = (testId: string) => `[data-testid="${testId}"]`;
const MODAL = ".ui-modal";
const STAMP = "2026-01-01T00:00:00Z";

const automation = (
  automationId: string,
  name: string,
  folderId?: string,
  runs: string[] = []
) => ({
  id: automationId,
  name,
  tags: [],
  steps: runs.length
    ? runs.map((other) => ({ kind: "run-automation", automationId: other }))
    : [{ kind: "send-command", command: "make" }],
  triggers: [],
  createdAt: STAMP,
  updatedAt: STAMP,
  ...(folderId ? { folderId } : {}),
});

/** "Release" runs "Build" and "Notify the team"; folders Deploy / Prod. */
const AUTOMATION_DATA = {
  folders: [
    { id: "f-deploy", name: "Deploy", parentId: null, isExpanded: true },
    { id: "f-prod", name: "Prod", parentId: "f-deploy", isExpanded: true },
  ],
  automations: [
    automation("release", "Release to the Frankfurt replicas", "f-prod", ["build", "notify"]),
    automation("build", "Build", "f-deploy"),
    automation("notify", "Notify the team"),
    automation("cleanup", "Nightly cleanup"),
  ],
};

/** What "Export settings…" can tick: Settings, beside a connection. */
const BACKUP_SECTIONS = [
  { id: "connections", label: "Connections", itemCount: 3 },
  { id: "settings", label: "Settings", itemCount: 1 },
].map((sec) => ({
  ...sec,
  description: sec.label,
  containsSecrets: false,
  requiresEncryption: false,
  present: true,
}));

/** Three custom themes, "Forest" in use (#9198). */
const THEME_SETTINGS = {
  theme: "custom:forest",
  customThemes: [
    ["ocean", "Ocean"],
    ["forest", "Forest"],
    ["dusk", "Dusk at the Frankfurt office"],
  ].map(([themeId, name]) => ({
    id: themeId,
    name,
    colorScheme: "dark",
    baseTheme: "dark",
    colors: {},
  })),
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(
  page: Page,
  theme: string,
  settingsOverrides?: Record<string, unknown>
): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    {
      populated: true,
      automationData: AUTOMATION_DATA,
      answers: { list_backup_sections: BACKUP_SECTIONS },
      ...(settingsOverrides ? { settingsOverrides } : {}),
    }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(async (t) => {
    const state = window.__visual.store.getState() as unknown as {
      loadAutomations(): Promise<void>;
      loadWorkspaces(): Promise<void>;
      openSettingsTab(target: { category: string }): void;
    };
    await Promise.all([state.loadAutomations(), state.loadWorkspaces()]);
    window.__visual.applyTheme(t);
    state.openSettingsTab({ category: "import" });
  }, theme);
  await page.locator(id("import-migration-settings")).waitFor();
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  for (const theme of ["dark", "light"]) {
    const where = `${viewport.width}x${viewport.height}--${theme}`;

    test.describe(`export picker at ${where}`, () => {
      test.use({ viewport });

      /** Audit the open dialog, check that it fits the window, and screenshot it. */
      async function check(page: Page, name: string): Promise<void> {
        await settle(page);
        const path = join(SCREENS, "export-picker", `${name}--${where}.png`);
        await page.screenshot({ path });
        await test.info().attach(`${name} (${where})`, { path, contentType: "image/png" });
        const issues = await page.evaluate(auditLayout, {
          root: MODAL,
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues, name).toEqual([]);
        const box = (await page.locator(MODAL).boundingBox())!;
        expect.soft(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        expect.soft(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      }

      test("connections", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("import-migration-json-export-btn")).click();
        await page.locator(id("export-picker")).waitFor();
        await check(page, "connections");
      });

      test("automations, one called automation left out", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("import-migration-automations-export-btn")).click();
        const picker = "automation-export-picker";
        await page.locator(id(picker)).waitFor();
        await expect(page.locator(id(`${picker}-row-release`))).toContainText(
          "Runs “Build”, “Notify the team”"
        );
        await check(page, "automations");
        await page.locator(id(`${picker}-check-notify`)).click();
        await expect(page.locator(id(`${picker}-missing`))).toContainText("“Notify the team”");
        await check(page, "automations-missing");
      });

      test("settings export and import", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("import-migration-settings-export-btn")).click();
        await expect(page.locator(id("backup-export-title"))).toHaveText("Export settings");
        await page.locator(id("backup-export-section-settings")).waitFor();
        await check(page, "settings-export");
        await page.locator(id("backup-export-next")).click();
        await expect(page.locator(id("backup-export-plain"))).toHaveAttribute(
          "aria-checked",
          "true"
        );
        await expect(page.locator(id("backup-export-passphrase"))).toHaveCount(0);
        await check(page, "settings-export-passphrase");
        await page.keyboard.press("Escape");
        await page.locator(MODAL).waitFor({ state: "detached" });
        await page.locator(id("import-migration-settings-import-btn")).click();
        await expect(page.locator(id("backup-restore-title"))).toHaveText("Import settings");
        await check(page, "settings-import");
      });

      test("themes, the one in use ticked", async ({ page }) => {
        await boot(page, theme, THEME_SETTINGS);
        await page.locator(id("import-migration-themes-export-btn")).click();
        const picker = "theme-export-picker";
        await page.locator(id(picker)).waitFor();
        await expect(page.locator(id("theme-export-title"))).toHaveText("Export themes");
        const ticks = ["ocean", "forest", "dusk"].map((t) => id(`${picker}-check-${t}`));
        await expect(page.locator(ticks[0])).toHaveAttribute("aria-checked", "false");
        await expect(page.locator(ticks[1])).toHaveAttribute("aria-checked", "true");
        await expect(page.locator(ticks[2])).toHaveAttribute("aria-checked", "false");
        await expect(page.locator(id(`${picker}-row-forest`))).toContainText("In use");
        await check(page, "themes");
      });

      test("workspaces", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("import-migration-workspaces-export-btn")).click();
        await page.locator(id("workspace-export-picker")).waitFor();
        await check(page, "workspaces");
      });
    });
  }
}
