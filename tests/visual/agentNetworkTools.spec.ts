/**
 * #6878: network tools for connections saved on a remote agent. A saved SSH
 * connection on the lab agent has a "Network tools" submenu; Ping opens a tab
 * that runs on that agent ("This tab only"), leaving the tool's own "Run on"
 * choice as it is. A tab on an agent that is not connected says so and offers
 * Connect agent. Screenshots and `index.json` land in
 * screens/agent-network-tools/ for review.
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

const DIR = join(SCREENS, "agent-network-tools");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const HOST = "db1.lab.internal";
const DEFINITION = {
  id: "lab-db",
  name: "Lab database",
  sessionType: "ssh",
  config: { host: HOST, port: 22, username: "ops" },
  persistent: false,
  folderId: null,
};
const STATES = {
  "agent-connection-menu":
    "A connection saved on the connected lab agent, its context menu showing the " +
    "Network tools submenu: Ping, Traceroute, DNS lookup, Port check.",
  "ping-on-agent":
    "Ping chosen from that submenu: the ping tab is titled after the host, prefilled " +
    "with it, and runs on the lab agent, marked 'This tab only'.",
  "agent-offline":
    "A ping tab that runs on an agent which is not connected: 'Run on' with the " +
    "picker and its 'This tab only' tag on one line; below it, on a line of its own, " +
    "the status '<agent> is offline.' with Connect agent (#7090).",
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
    ({ definition }) => {
      window.__VISUAL_SCENARIO__ = {
        populated: true,
        agentDefinitions: { "agent-lab": [definition] },
      };
    },
    { definition: DEFINITION }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.locator(id(`agent-definition-${DEFINITION.id}`)).waitFor();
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
    test.describe(`network tools on an agent at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shot(page: Page, state: State): Promise<void> {
        await settle(page);
        await page.screenshot({ path: join(DIR, `${state}--${size}--${theme}.png`) });
      }

      test("a connection saved on an agent pings from that agent", async ({ page }) => {
        await boot(page, theme);

        await page.locator(id(`agent-definition-${DEFINITION.id}`)).click({ button: "right" });
        await page.locator(id("context-agent-def-network-tools")).click();
        const submenu = page.locator(id("context-agent-def-network-tools-submenu"));
        await expect(submenu.locator('[role="menuitem"]')).toHaveText([
          "Ping…",
          "Traceroute…",
          "DNS lookup…",
          "Port check…",
        ]);
        // The same submenu as a local connection's: each tool with its icon (#8342).
        await expect(submenu.locator('[role="menuitem"] svg')).toHaveCount(4);
        await shot(page, "agent-connection-menu");

        await page.locator(id("context-agent-def-ping")).click();
        await expect(page.locator(shown("ping-host"))).toHaveValue(HOST);
        await expect(page.locator('[data-testid=tab-bar] [role="tab"]').last()).toContainText(
          `Ping: ${HOST}`
        );
        await expect(page.locator(shown("network-runloc-ping"))).toContainText("Agent ·");
        await expect(page.locator(shown("network-runloc-tab-only-ping"))).toHaveText(
          "This tab only"
        );
        await expect(page.locator(shown("network-runloc-offline-ping"))).toHaveCount(0);
        await shot(page, "ping-on-agent");
      });

      test("a tab on an agent that is not connected offers Connect agent", async ({ page }) => {
        await boot(page, theme);
        await page.evaluate((host) => {
          window.__visual.store
            .getState()
            .openNetworkDiagnosticTab("ping", host, undefined, undefined, {
              kind: "agent",
              agentId: "agent-edge",
            });
        }, HOST);
        const offline = page.locator(shown("network-runloc-offline-ping"));
        await expect(offline.locator('[role="status"]')).toHaveText(/ is offline\.$/);
        await expect(offline).not.toContainText("This tab only");
        await expect(page.locator(shown("network-runloc-tab-only-ping"))).toHaveText(
          "This tab only"
        );
        await expect(page.locator(shown("network-runloc-ping"))).toHaveAttribute(
          "aria-label",
          "Run Ping on"
        );
        const connect = page.locator(shown("network-runloc-connect-ping"));
        await expect(connect).toHaveText("Connect agent");
        // The way forward is the primary action; Start waits for it (#8337).
        await expect(connect).toHaveClass(/ui-btn--primary/);
        const start = page.locator(shown("ping-start"));
        await expect(start).toHaveAttribute("aria-disabled", "true");
        const reasonId = await start.getAttribute("aria-describedby");
        expect(reasonId).toBeTruthy();
        await expect(offline.locator(`[id="${reasonId}"]`)).toContainText("Connect the agent");
        // One tone and one glyph: the warning triangle on amber, no red status dot.
        await expect(offline).toHaveClass(/ui-pane-notice--warning/);
        await expect(offline.locator('[data-icon="warning"]')).toHaveCount(1);
        await expect(offline.locator(".status-dot")).toHaveCount(0);
        await shot(page, "agent-offline");
      });
    });
  }
}
