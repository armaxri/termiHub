/**
 * The one just-saved mark (#7954) in every list that saves from an editor
 * (#8029): Connections, an agent's connections, Workspaces, Services and the
 * network monitors. In the rendered app the saved row carries the shared
 * `ui-row--just-saved` wash, with no leading bar, beside a selected (or
 * focused) row, so no list shows two selected-looking rows.
 *
 * Shots land in `test-results/screens/just-saved-rows/` for human review.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

test.use({ viewport: { width: 1280, height: 800 } });

const id = (testId: string) => `[data-testid="${testId}"]`;

/** Two connections on the lab agent, so one is selected and one saved. */
const AGENT_DEFINITIONS = {
  "agent-lab": [
    {
      id: "def-shell",
      name: "Lab shell",
      sessionType: "shell",
      config: {},
      persistent: false,
      folderId: null,
    },
    {
      id: "def-bench",
      name: "Bench board",
      sessionType: "serial",
      config: { port: "/dev/ttyUSB9", baudRate: "115200" },
      persistent: false,
      folderId: null,
    },
  ],
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, view: string): Promise<void> {
  await page.addInitScript((definitions) => {
    window.__VISUAL_SCENARIO__ = { populated: true, agentDefinitions: definitions };
  }, AGENT_DEFINITIONS);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((v) => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== v) state.setSidebarView(v);
  }, view);
}

/** Mark the row as saved, as its editor does, and check the shared mark. */
async function expectJustSaved(
  page: Page,
  list: string,
  key: string,
  row: Locator,
  other: Locator
): Promise<void> {
  await page.evaluate(([l, k]) => window.__visual.markRowSaved(l, k), [list, key] as const);
  await expect(row).toHaveAttribute("data-just-saved", "true");
  await expect(row).toHaveClass(/ui-row--just-saved/);
  await expect(other).not.toHaveClass(/ui-row--just-saved/);
  // A wash, and no leading bar: never a second selected row.
  const look = await row.evaluate((el) => {
    const style = getComputedStyle(el);
    return { wash: style.backgroundImage, bar: style.boxShadow };
  });
  expect(look.wash).toContain("gradient");
  expect(look.bar).toBe("none");
  await expect(row).not.toHaveClass(/ui-row--selected/);
  await parkPointer(page);
  await settle(page);
}

async function shot(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const file = join(SCREENS, "just-saved-rows", `${name}.png`);
  await page.locator(id("sidebar")).screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(name, { path: file, contentType: "image/png" });
}

/** The wrapper that draws a tree row's states. */
const treeRow = (page: Page, testId: string) =>
  page
    .locator(id(testId))
    .locator("xpath=ancestor::div[contains(@class, 'connection-tree__item-row')][1]");

test("a saved connection shows the shared mark beside the selected one (#8029)", async ({
  page,
}, testInfo) => {
  await boot(page, "connections");
  const selected = page.locator(id("connection-item-Scratch"));
  await selected.click();
  await expect(treeRow(page, "connection-item-Scratch")).toHaveClass(/ui-row--selected/);
  await expectJustSaved(
    page,
    "connections",
    "Work/Build Box",
    treeRow(page, "connection-item-Work/Build Box"),
    treeRow(page, "connection-item-Scratch")
  );
  await shot(page, "connections", testInfo);
});

test("a saved agent connection shows the shared mark beside the selected one (#8029)", async ({
  page,
}, testInfo) => {
  await boot(page, "connections");
  const selected = page.locator(id("agent-definition-def-shell"));
  await selected.click();
  await expect(treeRow(page, "agent-definition-def-shell")).toHaveClass(/ui-row--selected/);
  await expectJustSaved(
    page,
    "agentConnections",
    "agent-lab/def-bench",
    treeRow(page, "agent-definition-def-bench"),
    treeRow(page, "agent-definition-def-shell")
  );
  await page.locator(id("agent-definition-def-bench")).scrollIntoViewIfNeeded();
  await shot(page, "agent-connections", testInfo);
});

test("a saved workspace shows the shared mark (#8029)", async ({ page }, testInfo) => {
  await boot(page, "workspaces");
  await page.locator(id("workspace-list")).waitFor();
  await page.locator(id("workspace-item-ws-1")).focus();
  await expectJustSaved(
    page,
    "workspaces",
    "ws-2",
    page.locator(id("workspace-row-ws-2")),
    page.locator(id("workspace-row-ws-1"))
  );
  await shot(page, "workspaces", testInfo);
});

test("a saved service shows the shared mark (#8029)", async ({ page }, testInfo) => {
  await boot(page, "services");
  await page.locator(id("tunnel-item-tun-db")).waitFor();
  await page.locator(id("tunnel-item-tun-socks")).focus();
  await expectJustSaved(
    page,
    "services",
    "tunnel:tun-db",
    page.locator(id("tunnel-row-tun-db")),
    page.locator(id("tunnel-row-tun-socks"))
  );
  await shot(page, "services", testInfo);
});

test("a saved monitor shows the shared mark (#8029)", async ({ page }, testInfo) => {
  await boot(page, "network-tools");
  await page.locator(id("monitor-row-mon-api")).waitFor();
  await page.locator(id("monitor-row-mon-docs")).focus();
  await expectJustSaved(
    page,
    "monitors",
    "mon-api",
    page.locator(id("monitor-item-mon-api")),
    page.locator(id("monitor-item-mon-docs"))
  );
  await shot(page, "monitors", testInfo);
});
