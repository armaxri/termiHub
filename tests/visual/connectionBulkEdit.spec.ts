/**
 * "Edit N connections…" (#7231), in the rendered app.
 *
 * - With several connections selected, the row menu offers "Edit 3
 *   connections…"; the dialog shows the shared username, jump host and icon
 *   color, and "(mixed)" where the values differ.
 * - A selection with another type says which connections keep their username
 *   and jump host.
 * - Saving changes the icons at once and offers one Undo, which puts them back.
 *
 * Screenshots land in screens/connection-bulk-edit/ for human review, in the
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

const row = (page: Page, id: string) => page.locator(`[data-testid="connection-item-${id}"]`);
const tid = (page: Page, id: string) => page.locator(`[data-testid="${id}"]`);

function ssh(name: string, username: string, iconColor?: string) {
  return {
    id: `bulk-${name}`,
    name,
    folderId: null,
    config: { type: "ssh", config: { host: `${name}.example.com`, port: 22, username } },
    ...(iconColor ? { iconColor } : {}),
  };
}

const SCENARIO: VisualScenario = {
  populated: true,
  extraConnections: [
    ssh("web-01", "deploy", "blue"),
    ssh("web-02", "deploy", "blue"),
    ssh("db-01", "postgres"),
    {
      id: "bulk-console",
      name: "console",
      folderId: null,
      config: { type: "local", config: { shell: "bash" } },
    },
  ],
};

test.use({ viewport: { width: 1100, height: 760 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.addInitScript((sc) => {
    window.__VISUAL_SCENARIO__ = sc;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await row(page, "bulk-web-01").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

async function shot(page: Page, testInfo: TestInfo, name: string, label: string): Promise<void> {
  await settle(page);
  const file = join(SCREENS, "connection-bulk-edit", `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(label, { path: file, contentType: "image/png" });
}

async function select(page: Page, names: string[]): Promise<void> {
  await row(page, `bulk-${names[0]}`).click();
  for (const name of names.slice(1)) {
    await row(page, `bulk-${name}`).click({ modifiers: ["ControlOrMeta"] });
  }
}

for (const theme of ["dark", "light"] as const) {
  test(`Edit 3 connections… shows the shared fields and (mixed) (${theme})`, async ({
    page,
  }, testInfo) => {
    await boot(page, theme);
    await select(page, ["web-01", "web-02", "db-01"]);
    await row(page, "bulk-web-01").click({ button: "right" });
    await expect(tid(page, "context-connection-bulk-edit")).toHaveText("Edit 3 connections…");
    await shot(page, testInfo, `menu-${theme}`, `Edit 3 connections… in the row menu (${theme})`);

    await tid(page, "context-connection-bulk-edit").click();
    const dialog = tid(page, "bulk-edit-dialog");
    await expect(dialog).toContainText("Edit 3 connections");
    await expect(dialog).toContainText("Username (mixed)");
    await expect(dialog).toContainText("Icon color (mixed)");
    await expect(tid(page, "bulk-edit-username")).toHaveAttribute("placeholder", "(mixed)");
    await expect(tid(page, "bulk-edit-skip-note")).toHaveCount(0);
    await shot(page, testInfo, `dialog-mixed-${theme}`, `mixed username and color (${theme})`);

    await tid(page, "icon-color-swatch-green").click();
    await expect(dialog).toContainText("Icon color");
    await expect(dialog).not.toContainText("Icon color (mixed)");
    await shot(page, testInfo, `dialog-changed-${theme}`, `a color picked for all (${theme})`);

    // #7328: a touched (mixed) field goes back to untouched, by its own
    // action or by emptying it.
    await tid(page, "bulk-edit-username").fill("ops");
    await expect(dialog).not.toContainText("Username (mixed)");
    await expect(tid(page, "bulk-edit-reset-username")).toHaveText("Back to (mixed)");
    await expect(tid(page, "bulk-edit-reset-icon-color")).toBeVisible();
    await shot(
      page,
      testInfo,
      `dialog-reset-${theme}`,
      `Back to (mixed) on touched fields (${theme})`
    );
    await tid(page, "bulk-edit-username").fill("");
    await expect(dialog).toContainText("Username (mixed)");
    await expect(dialog).not.toContainText("Enter a username.");
    await tid(page, "bulk-edit-reset-icon-color").click();
    await expect(dialog).toContainText("Icon color (mixed)");
    await tid(page, "icon-color-swatch-green").click();

    await tid(page, "bulk-edit-save").click();
    await expect(dialog).toHaveCount(0);
    const toast = tid(page, "bulk-edit-undo-toast");
    await expect(toast).toContainText("Changed 3 connections");
    await shot(page, testInfo, `saved-${theme}`, `saved, with one Undo (${theme})`);

    await tid(page, "bulk-edit-undo-toast-undo").click();
    await expect(toast).toHaveCount(0);
  });

  test(`a selection with another type names what keeps its fields (${theme})`, async ({
    page,
  }, testInfo) => {
    await boot(page, theme);
    await select(page, ["web-01", "web-02", "console"]);
    await row(page, "bulk-web-01").click({ button: "right" });
    await tid(page, "context-connection-bulk-edit").click();
    const dialog = tid(page, "bulk-edit-dialog");
    await expect(dialog).toContainText("Username");
    await expect(dialog).not.toContainText("Username (mixed)");
    await expect(tid(page, "bulk-edit-username")).toHaveValue("deploy");
    await expect(tid(page, "bulk-edit-skip-note")).toContainText(
      "Username and jump host apply to the 2 SSH connections only. “console” keeps its"
    );
    await shot(page, testInfo, `dialog-other-type-${theme}`, `another type named (${theme})`);

    await tid(page, "bulk-edit-username").fill("ops");
    await tid(page, "bulk-edit-save").click();
    await expect(tid(page, "bulk-edit-undo-toast")).toContainText(
      "Changed 2 connections. Skipped: “console” has no username or jump host."
    );
    await shot(page, testInfo, `saved-skipped-${theme}`, `the skipped one named (${theme})`);
  });
}
