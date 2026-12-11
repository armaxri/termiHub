/**
 * Favorite connections (#7230), in the rendered app.
 *
 * - The pinned Favorites group sits above Saved and lists the starred
 *   connections; it collapses from its header.
 * - A row shows its star on hover; the row menu offers "Add to favorites" or
 *   "Remove from favorites".
 * - Nothing starred: no Favorites group.
 * - A connection starred on a remote agent that is offline (#7237) is listed
 *   from its kept look, muted, with the agent's state; the palette's "Toggle
 *   favorite…" lists the agents' connections with the agent's name.
 *
 * Screenshots land in screens/connection-favorites/ for human review, in the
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
const group = (page: Page) => page.locator('[data-testid="favorites-group"]');

function scenario(starred: string[]): VisualScenario {
  return {
    populated: true,
    extraConnections: ["prod-web", "staging-db", "build-box"].map((name) => ({
      id: `fav-${name}`,
      name,
      folderId: null,
      config: { type: "local", config: { shell: "bash" } },
      ...(starred.includes(name) ? { favorite: true } : {}),
    })),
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
  await row(page, "fav-prod-web").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

async function shot(page: Page, testInfo: TestInfo, name: string, label: string): Promise<void> {
  await settle(page);
  const file = join(SCREENS, "connection-favorites", `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(label, { path: file, contentType: "image/png" });
}

for (const theme of ["dark", "light"] as const) {
  test(`the Favorites group lists the starred connections above Saved (${theme})`, async ({
    page,
  }, testInfo) => {
    await boot(page, theme, scenario(["prod-web", "build-box"]));
    await expect(group(page)).toBeVisible();
    const rows = group(page).locator('[role="treeitem"]');
    await expect(rows).toHaveText(["prod-web", "build-box"]);
    const groupBox = await group(page).boundingBox();
    const savedBox = await page
      .locator('[data-testid="connection-list-group-connections"]')
      .boundingBox();
    expect(groupBox!.y).toBeLessThan(savedBox!.y);
    await shot(page, testInfo, `group-${theme}`, `Favorites above Saved (${theme})`);

    await rows.first().hover();
    await expect(page.locator('[data-testid="favorite-unstar-saved:fav-prod-web"]')).toBeVisible();
    // The tree's hover Connect button, with the star before it (#7307).
    const connect = page.locator('[data-testid="favorite-connect-saved:fav-prod-web"]');
    await expect(connect).toBeVisible();
    const connectBox = await connect.boundingBox();
    const starBox = await page
      .locator('[data-testid="favorite-unstar-saved:fav-prod-web"]')
      .boundingBox();
    expect(starBox!.x + starBox!.width).toBeLessThanOrEqual(connectBox!.x + 1);
    await shot(page, testInfo, `group-hover-${theme}`, `a favorite's star on hover (${theme})`);

    await rows.first().click({ button: "right" });
    await expect(page.locator("[data-testid=context-favorite-remove]")).toContainText(
      "Remove from favorites"
    );
    await shot(page, testInfo, `group-menu-${theme}`, `a favorite's menu (${theme})`);
    await page.keyboard.press("Escape");

    await page.locator('[data-testid="favorites-group-toggle"]').click();
    await expect(rows).toHaveCount(0);
    await shot(page, testInfo, `group-collapsed-${theme}`, `Favorites collapsed (${theme})`);
  });

  test(`a row's star and menu add it to favorites (${theme})`, async ({ page }, testInfo) => {
    await boot(page, theme, scenario([]));
    await expect(group(page)).toHaveCount(0);

    await row(page, "fav-staging-db").hover();
    const star = page.locator('[data-testid="connection-favorite-fav-staging-db"]');
    await expect(star).toBeVisible();
    await expect(star).toHaveAttribute("aria-label", "Add to favorites");
    await shot(page, testInfo, `row-star-${theme}`, `the row's star on hover (${theme})`);

    await row(page, "fav-staging-db").click({ button: "right" });
    await expect(page.locator("[data-testid=context-connection-favorite]")).toContainText(
      "Add to favorites"
    );
    await shot(page, testInfo, `row-menu-${theme}`, `Add to favorites in the row menu (${theme})`);
    await page.locator("[data-testid=context-connection-favorite]").click();
    await expect(group(page).locator('[role="treeitem"]')).toHaveText(["staging-db"]);
    await shot(page, testInfo, `starred-${theme}`, `the starred row in Favorites (${theme})`);
  });
}

for (const theme of ["dark", "light"] as const) {
  test(`a multi-selection stars all of its rows (${theme}) (#7307)`, async ({ page }, testInfo) => {
    await boot(page, theme, scenario(["build-box"]));
    await row(page, "fav-prod-web").click();
    await row(page, "fav-staging-db").click({ modifiers: ["ControlOrMeta"] });
    await row(page, "fav-prod-web").click({ button: "right" });
    const item = page.locator("[data-testid=context-connection-favorite]");
    await expect(item).toContainText("Add 2 to favorites");
    await shot(page, testInfo, `bulk-menu-${theme}`, `Add 2 to favorites (${theme})`);
    await item.click();
    await expect(group(page).locator('[role="treeitem"]')).toHaveText([
      "prod-web",
      "staging-db",
      "build-box",
    ]);
    await shot(page, testInfo, `bulk-starred-${theme}`, `the selection, starred (${theme})`);
  });
}

/** An agent row as the `agents` region carries it. */
function agent(id: string, name: string, connectionState: string, extra = {}) {
  return {
    id,
    name,
    config: { host: `${id}.example.com`, port: 22, username: "ops", authMethod: "password" },
    agentSettings: {},
    isExpanded: false,
    connectionState,
    ...extra,
  };
}

/** A shell definition saved on an agent. */
function definition(id: string, name: string, extra = {}) {
  return {
    id,
    name,
    sessionType: "shell",
    config: {},
    persistent: false,
    folderId: null,
    ...extra,
  };
}

/**
 * The lab agent is connected with two connections, one starred; the edge
 * gateway is offline with a starred serial connection known only from its
 * kept look (#7237).
 */
function agentScenario(): VisualScenario {
  return {
    ...scenario(["prod-web"]),
    agentsView: {
      agents: [
        agent("agent-lab", "Lab Pi", "connected", { favoriteConnections: ["def-build"] }),
        agent("agent-edge", "Edge gateway", "disconnected", {
          favoriteConnections: ["def-port"],
          favoriteConnectionDetails: {
            "def-port": { name: "Console port", sessionType: "serial", iconColor: "teal" },
          },
        }),
      ],
      sessions: {},
      definitions: {
        "agent-lab": [
          definition("def-build", "Build shell", { config: { shell: "bash" } }),
          definition("def-logs", "Log tail"),
        ],
      },
      folders: {},
    },
  };
}

for (const theme of ["dark", "light"] as const) {
  test(`an offline agent's starred connection is listed, muted (${theme})`, async ({
    page,
  }, testInfo) => {
    await boot(page, theme, agentScenario());
    const rows = group(page).locator('[role="treeitem"]');
    await expect(rows).toHaveCount(3);
    await expect(
      page.locator('[data-testid="favorite-agent-agent:agent-lab:def-build"]')
    ).toHaveText("On Lab Pi");
    const offline = page.locator('[data-testid="favorite-item-agent:agent-edge:def-port"]');
    await expect(offline).toContainText("Console port");
    await expect(
      page.locator('[data-testid="favorite-agent-agent:agent-edge:def-port"]')
    ).toHaveText("On Edge gateway · Not connected");
    await expect(offline).toHaveClass(/connection-tree__item--unavailable/);
    await shot(page, testInfo, `agent-offline-${theme}`, `an offline agent's favorite (${theme})`);

    // An agent favorite's two-line row has the hover Connect too (#7307).
    await offline.hover();
    await expect(
      page.locator('[data-testid="favorite-connect-agent:agent-edge:def-port"]')
    ).toBeVisible();
    await shot(
      page,
      testInfo,
      `agent-offline-hover-${theme}`,
      `an offline agent's favorite on hover (${theme})`
    );
  });

  test(`Toggle favorite… lists the agents' connections (${theme})`, async ({ page }, testInfo) => {
    await boot(page, theme, agentScenario());
    await page.evaluate(() => {
      const state = window.__visual.store.getState() as unknown as {
        setCommandPaletteOpen: (open: boolean) => void;
      };
      state.setCommandPaletteOpen(true);
    });
    const input = page.locator('[data-testid="command-palette-input"]');
    await input.fill("toggle favorite");
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-testid="command-palette-picker"]')).toContainText(
      "Toggle favorite…"
    );
    const item = (key: string) =>
      page.locator(`[data-testid="command-palette-item-favorite:${key}"]`);
    await expect(item("agent:agent-lab:def-build")).toContainText(
      "Remove from favorites · On Lab Pi"
    );
    await expect(item("agent:agent-edge:def-port")).toContainText("On Edge gateway");
    await expect(item("agent:agent-lab:def-logs")).toContainText("Add to favorites · On Lab Pi");
    await shot(
      page,
      testInfo,
      `palette-agents-${theme}`,
      `Toggle favorite… with agents (${theme})`
    );
  });
}
