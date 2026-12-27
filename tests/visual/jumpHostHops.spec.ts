/**
 * Jump-host hops in the connection editor (#9447), in the rendered app: a
 * two-hop chain shows Move up / Move down and Remove as shared Buttons in each
 * card's head, a move swaps the hops in the route, and Remove offers Undo
 * through the shared undo toast, which puts the hop back. The section and the
 * Undo toast are screenshotted for human review.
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

const CONNECTION_ID = "jump-hops-db";
const EDITOR = '.connection-editor:not([style*="display: none"])';
const id = (testId: string) => `${EDITOR} [data-testid="${testId}"]`;

const SCENARIO: VisualScenario = {
  populated: true,
  extraConnections: [
    {
      id: CONNECTION_ID,
      name: "db behind two bastions",
      folderId: null,
      config: {
        type: "ssh",
        config: {
          host: "db.internal",
          port: 22,
          username: "ops",
          authMethod: "agent",
          proxyJump: [
            { host: "outer.example.com", port: 22, username: "jump", authMethod: "agent" },
            { host: "inner.example.com", port: 2222, username: "jump", authMethod: "agent" },
          ],
        },
      },
    },
  ],
};

test.use({ viewport: { width: 1280, height: 900 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function shoot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = join(SCREENS, "jump-host-hops", `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(`jump host hops: ${name}`, { path: file, contentType: "image/png" });
}

test("jump-host hops reorder, and Remove offers Undo", async ({ page }, testInfo) => {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.evaluate((connectionId) => {
    const state = window.__visual.store.getState() as unknown as {
      openConnectionEditorTab(id: string): void;
    };
    state.openConnectionEditorTab(connectionId);
  }, CONNECTION_ID);

  const section = page.locator(id("jump-host-section"));
  await section.waitFor();
  await page.locator(id("jump-host-card-0")).scrollIntoViewIfNeeded();
  // The harness's SSH schema has no address fields, so the hops are read from
  // the connection path and the hop-named buttons.
  const remove = (i: number) => page.locator(id(`jump-host-remove-${i}`));
  await expect(remove(0)).toHaveAccessibleName("Remove Hop 1 (outer.example.com)");
  // Each card's head: Move up / Move down and Remove, all shared Buttons.
  const card0 = page.locator(id("jump-host-card-0"));
  await expect(card0.locator("[data-testid=jump-host-move-up]")).toBeDisabled();
  await expect(card0.locator("[data-testid=jump-host-move-down]")).toBeEnabled();
  await expect(remove(0)).toHaveClass(/ui-btn--danger/);
  await settle(page);
  await shoot(page, testInfo, "two-hop-chain");

  await card0.locator("[data-testid=jump-host-move-down]").click();
  await expect(remove(0)).toHaveAccessibleName("Remove Hop 1 (inner.example.com)");
  await expect(remove(1)).toHaveAccessibleName("Remove Hop 2 (outer.example.com)");
  await expect(page.locator(id("jump-host-path"))).toContainText(
    /inner\.example\.com.*outer\.example\.com.*db\.internal/s
  );

  await page.locator(id("jump-host-remove-1")).click();
  await expect(page.locator(id("jump-host-card-1"))).toHaveCount(0);
  const toast = page.locator("[data-testid=jump-host-removed-toast]");
  await expect(toast).toContainText("Hop 2 removed");
  await expect(toast).toContainText("outer.example.com");
  await settle(page);
  await shoot(page, testInfo, "removed-undo-toast");

  await page.locator("[data-testid=jump-host-removed-toast-undo]").click();
  await expect(remove(1)).toHaveAccessibleName("Remove Hop 2 (outer.example.com)");
  await expect(page.locator(id("jump-host-card-title-1"))).toHaveText("Hop 2 (innermost)");
});
