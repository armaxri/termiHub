/**
 * Connection delete with Undo (#6837), in the rendered app: a bulk delete of a
 * two-row selection confirms (no "cannot be undone", no opt-out), the rows go
 * at once and an Undo toast reads "Deleted 2 connections". Nothing reaches the
 * backend inside the undo window; Undo brings both rows back. The toast is
 * screenshotted in every built-in theme for human review.
 *
 * A connection an SSH tunnel routes through (#10236) always asks, names the
 * tunnel and says a running one will stop; that confirm is screenshotted at a
 * small and a common window size.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"] as const;
const IDS = ["undo-web01", "undo-db01", "undo-cache01"];
const row = (id: string) => `[data-testid="connection-item-${id}"]`;

const SCENARIO: VisualScenario = {
  populated: true,
  extraConnections: IDS.map((id) => ({
    id,
    name: id.slice("undo-".length),
    folderId: null,
    config: { type: "local", config: { shell: "bash" } },
  })),
};

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

test("a bulk connection delete offers Undo and Undo restores the rows", async ({
  page,
}, testInfo) => {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(row(IDS[0])).waitFor();
  await settle(page);

  await page.locator(row(IDS[0])).click();
  await page.locator(row(IDS[1])).click({ modifiers: ["ControlOrMeta"] });
  await page.locator(row(IDS[1])).click({ button: "right" });
  await page.locator("[data-testid=context-connection-delete]").click();

  const dialog = page.locator("[data-testid=confirm-delete-dialog]");
  await expect(dialog).toContainText("Delete 2 connections?");
  await expect(dialog).not.toContainText("cannot be undone");
  await expect(page.locator("[data-testid=confirm-delete-dont-ask-again]")).toHaveCount(0);
  await page.locator("[data-testid=confirm-delete-confirm]").click();

  await expect(page.locator(row(IDS[0]))).toHaveCount(0);
  await expect(page.locator(row(IDS[1]))).toHaveCount(0);
  await expect(page.locator(row(IDS[2]))).toBeVisible();
  const toast = page.locator("[data-testid=connection-delete-undo-toast]");
  await expect(toast).toContainText("Deleted 2 connections");
  await expect(page.locator("[data-testid=connection-delete-undo-toast-undo]")).toBeVisible();

  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "connection-delete-undo", `toast-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`connection delete undo toast (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }

  // Nothing is deleted on disk inside the undo window.
  const invoked = await page.evaluate(() => window.__VISUAL_INVOKED__ ?? []);
  expect(invoked).not.toContain("delete_connection");

  await page.locator("[data-testid=connection-delete-undo-toast-undo]").click();
  await expect(page.locator(row(IDS[0]))).toBeVisible();
  await expect(page.locator(row(IDS[1]))).toBeVisible();
  const after = await page.evaluate(() => window.__VISUAL_INVOKED__ ?? []);
  expect(after).not.toContain("delete_connection");
});

const TUNNEL_SCENARIO: VisualScenario = {
  ...SCENARIO,
  serviceData: {
    tunnels: {
      tunnels: [
        {
          id: "tun-db-forward",
          name: "db-forward",
          sshConnectionId: "undo-db01",
          tunnelType: {
            type: "local",
            config: {
              localHost: "127.0.0.1",
              localPort: 15432,
              remoteHost: "db",
              remotePort: 5432,
            },
          },
          autoStart: false,
          reconnectOnDisconnect: false,
        },
      ],
      states: {
        "tun-db-forward": {
          tunnelId: "tun-db-forward",
          status: "connected",
          stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
        },
      },
    },
    services: {},
  },
};

test("deleting a connection a tunnel uses names the tunnel and always asks", async ({
  page,
}, testInfo) => {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, TUNNEL_SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(row(IDS[1])).waitFor();
  await settle(page);

  await page.locator(row(IDS[1])).click({ button: "right" });
  await page.locator("[data-testid=context-connection-delete]").click();

  const dialog = page.locator("[data-testid=confirm-delete-dialog]");
  await expect(dialog).toContainText(
    "This connection is used by the SSH tunnel “db-forward”, which is running and will stop."
  );
  await expect(page.locator("[data-testid=confirm-delete-dont-ask-again]")).toHaveCount(0);

  for (const size of [
    { width: 800, height: 600 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(size);
    await settle(page);
    const file = join(
      SCREENS,
      "connection-delete-undo",
      `tunnel-confirm-${size.width}x${size.height}.png`
    );
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`tunnel-referenced delete confirm (${size.width}x${size.height})`, {
      path: file,
      contentType: "image/png",
    });
  }
});
