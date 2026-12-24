/**
 * #6777: a tunnel's or file server's tab shows its service's state. Four
 * service tabs are open — a running, a reconnecting and a failed tunnel, and a
 * failed file server — each with the terminal tabs' mark beside its type icon
 * and the state in its accessible name. A stopped one has no mark.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    /** What the harness exposes (see harness/boot.ts). */
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "service-tab-state");

const LOCAL = {
  type: "local",
  config: { localHost: "127.0.0.1", localPort: 15432, remoteHost: "db", remotePort: 5432 },
};
const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };

function tunnel(
  id: string,
  name: string,
  status: string,
  error?: string,
  stats: Record<string, number> = STATS
) {
  return {
    config: {
      id,
      name,
      sshConnectionId: "Work/Build Box",
      tunnelType: LOCAL,
      autoStart: false,
      reconnectOnDisconnect: true,
    },
    state: { tunnelId: id, status, error, stats },
  };
}

const TUNNELS = [
  tunnel("t-run", "Billing API", "connected"),
  tunnel("t-again", "Metrics", "reconnecting", "The connection dropped"),
  tunnel("t-fail", "Shop database", "error", "Authentication failed"),
  tunnel("t-off", "Staging", "disconnected"),
  // Runs, but what it reaches refuses (#8414): the warning mark, not the green dot.
  tunnel("t-refused", "Orders database", "connected", undefined, {
    ...STATS,
    refused: 3,
    lastRefusedMs: 0,
  }),
];

const SCENARIO: VisualScenario = {
  serviceData: {
    tunnels: {
      tunnels: TUNNELS.map((t) => t.config),
      states: Object.fromEntries(TUNNELS.map((t) => [t.config.id, t.state])),
    },
    services: {
      servers: [
        {
          id: "s-fail",
          name: "Firmware share",
          serverType: "http",
          rootDirectory: "/srv/share",
          bindHost: "127.0.0.1",
          port: 8080,
          autoStart: false,
          readOnly: true,
        },
      ],
      states: {
        "s-fail": { serverId: "s-fail", status: "error", error: "Port in use", stats: STATS },
      },
    },
  },
};

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(() => {
    const s = window.__visual.store.getState();
    for (const id of ["t-run", "t-again", "t-off", "t-fail", "t-refused"])
      s.openTunnelEditorTab(id);
    s.openServerEditorTab("s-fail");
  });
  await settle(page);
}

const tab = (page: Page, name: string) =>
  page.locator('[data-testid=tab-bar] [role="tab"]', { hasText: name });

test("a service tab shows its service's state (#6777)", async ({ page }) => {
  await boot(page);

  const expected: [string, string, string | null][] = [
    ["Billing API", "Billing API, tunnel, running", "connected"],
    ["Metrics", "Metrics, tunnel, reconnecting", "connecting"],
    ["Shop database", "Shop database, tunnel, error", "failed"],
    ["Staging", "Staging, tunnel, stopped", null],
    [
      "Orders database",
      "Orders database, tunnel, running, but what it reaches refuses connections",
      "degraded",
    ],
    ["Firmware share", "Firmware share, file server, error", "failed"],
  ];
  for (const [name, label, mark] of expected) {
    const el = tab(page, name);
    await expect(el, name).toHaveAttribute("aria-label", label);
    // The type icon stays; the mark sits beside it.
    await expect(el.locator('[data-testid^="tab-icon-"]'), name).toHaveCount(1);
    const dot = el.locator('[data-testid^="tab-state-dot-"]');
    if (mark) await expect(dot, name).toHaveClass(new RegExp(`tab__state-dot--${mark}`));
    else await expect(dot, name).toHaveCount(0);
    // #8414: a running tunnel that does not work draws the warning triangle.
    if (mark === "degraded") {
      await expect(dot.locator("svg.lucide-triangle-alert"), name).toHaveCount(1);
    }
  }

  mkdirSync(DIR, { recursive: true });
  await page
    .locator("[data-testid=tab-bar]")
    .first()
    .screenshot({ path: join(DIR, "service-tabs--error--1280x800--dark.png") });
  await page.screenshot({ path: join(DIR, "service-tabs--1280x800--dark.png") });
});
