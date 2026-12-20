/**
 * #6833: network tools start from a host the app already knows. A saved SSH
 * connection's context menu has a "Network tools" submenu (Ping…, Traceroute…,
 * DNS lookup…, Port check…, #7089), each with the icon its sidebar launcher
 * shows (#8342); Port check opens the port check titled after
 * the host and prefilled with its host and port. A port check's open port 22
 * leads to a new SSH connection from the row's menu. The connection's menu also
 * offers New tunnel… (#7089), and the command palette finds each tool by name
 * (#7089). Screenshots and `index.json` land in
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
    "Ping…, Traceroute…, DNS lookup…, Port check…, each with its tool's icon.",
  "port-check-prefilled":
    "Port check chosen from that submenu: the Port check tab is titled after the host, " +
    "its heading reads Port check with Run on right below it, and it starts with the " +
    "connection's host and port filled in.",
  "result-row-menu":
    "A finished port check with the menu of the open port 22 row: copy its address or row, " +
    "check the port again, ping the host, or start a new SSH connection to it.",
  "connection-menu-new-tunnel":
    "A saved SSH connection's context menu: New tunnel… sits below the Network tools submenu.",
  "new-tunnel-from-connection":
    "New tunnel… chosen from that menu: the tunnel editor opens with this connection chosen.",
  "palette-network-tools":
    "The command palette searched for 'ping': Ping host… and Ping sweep… open those tools.",
  "palette-port-check":
    "The command palette searched for 'scan ports': the port tool is found as Port check….",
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

/** The submenu items' test id suffixes and the tool each opens. */
const SUBMENU_TOOLS: Record<string, string> = {
  ping: "ping",
  traceroute: "traceroute",
  "dns-lookup": "dns-lookup",
  "port-check": "port-scanner",
};

/** The icon (its lucide class) of `<prefix><suffix>` for each suffix of `keys`. */
async function iconClasses(
  page: Page,
  prefix: string,
  keys: Record<string, string>
): Promise<Record<string, string>> {
  return page.evaluate(
    ({ prefix, suffixes }) =>
      Object.fromEntries(
        suffixes.map((suffix) => {
          const svg = document.querySelector(`[data-testid="${prefix}${suffix}"] svg`);
          return [suffix, svg?.getAttribute("class") ?? ""];
        })
      ),
    { prefix, suffixes: Object.keys(keys) }
  );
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
        await expect(items).toHaveText(["Ping…", "Traceroute…", "DNS lookup…", "Port check…"]);
        await shot(page, "connection-menu");

        // Each tool shows the icon its Network tools launcher shows (#8342).
        const menuIcons = await iconClasses(page, "context-connection-", SUBMENU_TOOLS);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await page.evaluate(() =>
          (
            window.__visual.store.getState() as unknown as { setSidebarView(v: string): void }
          ).setSidebarView("network-tools")
        );
        await page.locator(id("network-quick-action-ping")).waitFor();
        const launcherIcons = await iconClasses(
          page,
          "network-quick-action-",
          Object.fromEntries(Object.values(SUBMENU_TOOLS).map((tool) => [tool, tool]))
        );
        expect(new Set(Object.values(menuIcons)).size, "four different icons").toBe(4);
        for (const [testId, tool] of Object.entries(SUBMENU_TOOLS)) {
          expect(menuIcons[testId], `${testId} shows ${tool}'s icon`).toBe(launcherIcons[tool]);
        }
        await page.evaluate(() =>
          (
            window.__visual.store.getState() as unknown as { setSidebarView(v: string): void }
          ).setSidebarView("connections")
        );
        await openNetworkTools(page);

        await page.locator(id("context-connection-port-check")).click();
        await expect(page.locator(shown("port-scanner-host"))).toHaveValue(HOST);
        await expect(page.locator(shown("port-scanner-ports"))).toHaveValue("2222");
        await expect(page.locator('[data-testid=tab-bar] [role="tab"]').last()).toContainText(
          `Port check: ${HOST}`
        );
        // One name, and Run on right below the heading (#7089).
        const panel = page.locator(shown("port-scanner-panel"));
        await expect(panel.locator(".network-panel__title")).toHaveText("Port check");
        await expect(
          panel.locator(".network-panel__header + .network-panel__runbar")
        ).toBeVisible();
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
          "Check this port again",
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

      test("an SSH connection opens a new tunnel through it (#7089)", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id(`connection-item-${CONNECTION.id}`)).click({ button: "right" });
        const item = page.locator(id("context-connection-new-tunnel"));
        await expect(item).toHaveText("New tunnel…");
        await shot(page, "connection-menu-new-tunnel");

        await item.click();
        await expect(page.locator(id("tunnel-editor-ssh-connection"))).toContainText(
          CONNECTION.name
        );
        await shot(page, "new-tunnel-from-connection");
      });

      test("the command palette finds each network tool (#7089)", async ({ page }) => {
        await boot(page, theme);
        await page.evaluate(() =>
          (
            window.__visual.store.getState() as unknown as Record<string, (open: boolean) => void>
          ).setCommandPaletteOpen(true)
        );
        const input = page.locator(id("command-palette-input"));
        await input.fill("ping");
        await expect(
          page.locator(id("command-palette-item-command:network-tool-ping"))
        ).toBeVisible();
        await expect(
          page.locator(id("command-palette-item-command:network-tool-ping-sweep"))
        ).toBeVisible();
        await shot(page, "palette-network-tools");

        await input.fill("scan ports");
        const port = page.locator(id("command-palette-item-command:network-tool-port-scanner"));
        await expect(port).toContainText("Port check…");
        await shot(page, "palette-port-check");

        await input.press("Enter");
        await expect(page.locator(shown("port-scanner-panel"))).toBeVisible();
      });
    });
  }
}
