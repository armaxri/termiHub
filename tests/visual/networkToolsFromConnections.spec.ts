/**
 * #6833: network tools start from a host the app already knows. A saved SSH
 * connection's context menu has a "Network tools" submenu (Ping, Traceroute,
 * Port check); Port check opens the port scanner titled after the host and
 * prefilled with its host and port. A port scan's open port 22 leads to a new
 * SSH connection from the row's menu. Screenshots and `index.json` land in
 * screens/network-tools-from-connections/ for review.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "network-tools-from-connections");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const TASK = "task-1";
const HOST = "db1.example.com";
const CONNECTION = {
  id: "net-db1",
  name: "Database 1",
  folderId: null,
  config: { type: "ssh", config: { host: HOST, port: 2222, username: "deploy" } },
};
const STATES = {
  "connection-menu":
    "A saved SSH connection's context menu with the Network tools submenu open: " +
    "Ping, Traceroute, Port check.",
  "port-check-prefilled":
    "Port check chosen from that submenu: the port scanner tab is titled after the host " +
    "and starts with the connection's host and port filled in.",
  "result-row-menu":
    "A finished port scan with the menu of the open port 22 row: copy its address or row, " +
    "scan the port again, ping the host, or start a new SSH connection to it.",
} as const;
type State = keyof typeof STATES;
const id = (testId: string) => `[data-testid="${testId}"]`;
const shown = (testId: string) =>
  `.network-diagnostic:not(.network-diagnostic--hidden) ${id(testId)}`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(
    ({ task, connection }) => {
      window.__VISUAL_SCENARIO__ = {
        populated: true,
        extraConnections: [connection],
        answers: { network_port_scan: task },
      };
    },
    { task: TASK, connection: CONNECTION }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.locator(id(`connection-item-${CONNECTION.id}`)).waitFor();
}

/** Right-click the saved connection and open its Network tools submenu. */
async function openNetworkTools(page: Page): Promise<void> {
  await page.locator(id(`connection-item-${CONNECTION.id}`)).click({ button: "right" });
  await page.locator(id("context-connection-network-tools")).click();
  await page.locator(id("context-connection-network-tools-submenu")).waitFor();
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: WINDOWS.flatMap((w) =>
          THEMES.map((theme) => `${name}--${w.width}x${w.height}--${theme}.png`)
        ),
      })),
      null,
      2
    )}\n`
  );
});

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of THEMES) {
    test.describe(`network tools from connections at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shot(page: Page, state: State): Promise<void> {
        await settle(page);
        await page.screenshot({ path: join(DIR, `${state}--${size}--${theme}.png`) });
      }

      test("a saved connection opens a port check, and an open port 22 leads to SSH", async ({
        page,
      }) => {
        await boot(page, theme);

        await openNetworkTools(page);
        const items = page.locator(
          `${id("context-connection-network-tools-submenu")} [role="menuitem"]`
        );
        await expect(items).toHaveText(["Ping", "Traceroute", "Port check"]);
        await shot(page, "connection-menu");

        await page.locator(id("context-connection-port-check")).click();
        await expect(page.locator(shown("port-scanner-host"))).toHaveValue(HOST);
        await expect(page.locator(shown("port-scanner-ports"))).toHaveValue("2222");
        await expect(page.locator('[data-testid=tab-bar] [role="tab"]').last()).toContainText(
          `Port scan: ${HOST}`
        );
        await shot(page, "port-check-prefilled");

        // Scan two ports; 22 answers.
        await page.locator(shown("port-scanner-ports")).fill("22,80");
        await page.locator(shown("port-scanner-run")).click();
        await page.evaluate(
          ({ task, host }) => {
            for (const [port, state] of [
              [22, "open"],
              [80, "closed"],
            ] as const) {
              window.__visual.emit("network-scan-result", {
                taskId: task,
                host,
                port,
                state,
                latencyMs: 0.8,
              });
            }
            window.__visual.emit("network-scan-complete", {
              taskId: task,
              summary: { total: 2, open: 1, closed: 1, filtered: 0, elapsedMs: 120 },
            });
          },
          { task: TASK, host: HOST }
        );
        await expect(page.locator(shown("port-scanner-run"))).toBeVisible();

        await page.locator(id("row-actions-port-scanner-result-0")).click();
        const menu = page.locator(id("row-menu-port-scanner-result"));
        // The row's copy entries come first (#7087), then where it leads.
        await expect(menu.locator('[role="menuitem"]')).toHaveText([
          "Copy address",
          "Copy row",
          "Scan this port again",
          "Ping this host",
          "New SSH connection to this host",
        ]);
        await shot(page, "result-row-menu");

        // The SSH action opens a new connection's editor on the host.
        await page.locator(id("row-action-port-scanner-result-new-ssh")).click();
        await expect(page.locator('[data-testid=tab-bar] [role="tab"]').last()).toContainText(
          "New SSH connection"
        );
      });
    });
  }
}
