/**
 * Duplicate, Copy and Paste of saved connections (#6841), in the rendered app.
 *
 * - The row menu names Duplicate and Copy with their shortcuts.
 * - Duplicate puts "Copy of web01" right after web01, selected and focused
 *   (not at the end of the list).
 * - A copy whose saved password could not be copied says so, with Edit.
 * - Copy two rows, then Paste from a folder's menu: the copies land in the
 *   folder under their own names, selected.
 *
 * Screenshots land in screens/connection-duplicate/ for human review, in the
 * dark and light themes.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const NAMES = ["web01", "web02", "web03"];
const row = (page: Page, id: string) => page.locator(`[data-testid="connection-item-${id}"]`);
const rowByName = (page: Page, name: string) =>
  page.locator('[data-testid^="connection-item-"]', { hasText: name });

function scenario(extra: Partial<VisualScenario> = {}): VisualScenario {
  return {
    populated: true,
    extraConnections: NAMES.map((name) => ({
      id: `dup-${name}`,
      name,
      folderId: null,
      config: { type: "local", config: { shell: "bash" } },
    })),
    ...extra,
  };
}

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string, s: VisualScenario): Promise<void> {
  await page.addInitScript((sc) => {
    window.__VISUAL_SCENARIO__ = sc;
  }, s);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await row(page, "dup-web01").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

async function shot(page: Page, testInfo: TestInfo, name: string, label: string): Promise<void> {
  await settle(page);
  const file = join(SCREENS, "connection-duplicate", `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(label, { path: file, contentType: "image/png" });
}

/** The text of each top-level connection row, top to bottom. */
async function rootRows(page: Page): Promise<string[]> {
  return page
    .locator('[data-testid^="connection-item-"]')
    .evaluateAll((rows) =>
      rows.filter((r) => !r.closest(".connection-tree__children")).map((r) => r.textContent ?? "")
    );
}

for (const theme of ["dark", "light"] as const) {
  test(`Duplicate puts the copy after the original, selected and focused (${theme})`, async ({
    page,
  }, testInfo) => {
    await boot(page, theme, scenario());
    await row(page, "dup-web01").click({ button: "right" });
    const duplicate = page.locator("[data-testid=context-connection-duplicate]");
    await expect(duplicate).toContainText(/Duplicate\s*(⌘|Ctrl\+)D/);
    await expect(page.locator("[data-testid=context-connection-copy]")).toContainText(
      /Copy\s*(⌘|Ctrl\+)C/
    );
    await shot(page, testInfo, `menu-${theme}`, `row menu with Duplicate and Copy (${theme})`);

    await duplicate.click();
    const copy = rowByName(page, "Copy of web01");
    await expect(copy).toHaveAttribute("aria-selected", "true");
    await expect(copy).toBeFocused();
    const rows = await rootRows(page);
    const copyAt = rows.findIndex((t) => t.includes("Copy of web01"));
    const originalAt = rows.findIndex((t) => t.includes("web01") && !t.includes("Copy of"));
    expect(copyAt).toBe(originalAt + 1);
    const invoked = await page.evaluate(() => window.__VISUAL_INVOKED__ ?? []);
    expect(invoked).toContain("duplicate_connection");
    await shot(page, testInfo, `duplicated-${theme}`, `the copy after web01 (${theme})`);
  });

  test(`a copy without its saved password says so (${theme})`, async ({ page }, testInfo) => {
    await boot(page, theme, scenario({ duplicateSecrets: "notCopied" }));
    await row(page, "dup-web02").click();
    await row(page, "dup-web02").press("ControlOrMeta+d");
    const toast = page.locator("[data-testid=connection-duplicate-secrets-toast]");
    await expect(toast).toContainText("Saved password not copied to “Copy of web02”");
    await expect(rowByName(page, "Copy of web02")).toHaveAttribute("aria-selected", "true");
    await shot(page, testInfo, `secrets-not-copied-${theme}`, `password not copied (${theme})`);
  });

  test(`Copy and Paste into a folder (${theme})`, async ({ page }, testInfo) => {
    await boot(page, theme, scenario());
    await row(page, "dup-web01").click();
    await row(page, "dup-web03").click({ modifiers: ["ControlOrMeta"] });
    await row(page, "dup-web03").press("ControlOrMeta+c");

    await page.locator('[data-testid="folder-toggle-Work"]').click({ button: "right" });
    const paste = page.locator("[data-testid=context-folder-paste]");
    await expect(paste).toBeEnabled();
    await expect(paste).toContainText(/Paste\s*(⌘|Ctrl\+)V/);
    await shot(page, testInfo, `paste-menu-${theme}`, `folder menu with Paste (${theme})`);

    await paste.click();
    const pasted = page.locator(
      '.connection-tree__children [data-testid^="connection-item-"][aria-selected="true"]'
    );
    await expect(pasted).toHaveCount(2);
    await expect(pasted.first()).toContainText("web01");
    await expect(pasted.last()).toContainText("web03");
    await shot(page, testInfo, `pasted-${theme}`, `copies pasted into Work (${theme})`);
  });
}
