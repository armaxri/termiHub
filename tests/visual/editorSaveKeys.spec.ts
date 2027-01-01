/**
 * The connection editor's save keys in the rendered app (#10056, #10061):
 * Enter in a jump-host hop field saves as from every other field, Cmd/Ctrl+S
 * saves from a hop field, and while Save is refused (an empty hop) the key
 * saves nothing and the footer says what is still needed, as a click does. A
 * saved edit closes the editor tab.
 */

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const CONNECTION_ID = "save-keys-db";
const EDITOR = '.connection-editor:not([style*="display: none"])';
const id = (testId: string) => `${EDITOR} [data-testid="${testId}"]`;

const SCENARIO: VisualScenario = {
  populated: true,
  extraConnections: [
    {
      id: CONNECTION_ID,
      name: "db behind a bastion",
      folderId: null,
      config: {
        type: "ssh",
        config: {
          host: "db.internal",
          port: 22,
          username: "ops",
          authMethod: "agent",
          proxyJump: [
            { host: "bastion.example.com", port: 22, username: "jump", authMethod: "agent" },
          ],
        },
      },
    },
  ],
};

test.use({ viewport: { width: 800, height: 600 } });

// The harness reports a Windows user agent, so the Save key is Ctrl+S.
const SAVE_KEY = "Control+s";

async function openEditor(page: Page): Promise<void> {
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
  await page.locator(id("jump-host-section")).waitFor();
}

// The harness's SSH schema gives a typed hop only its connect timeout field,
// the hop field these checks type in.
const HOP_FIELD = "jump-host-connect-timeout-0";

test("Enter in a jump-host hop field saves the connection", async ({ page }) => {
  await openEditor(page);
  const hopField = page.locator(id(HOP_FIELD));
  await hopField.scrollIntoViewIfNeeded();
  await hopField.click();
  await page.keyboard.press("Enter");
  await expect(page.locator(id("jump-host-section"))).toHaveCount(0);
});

test("Cmd/Ctrl+S saves from a hop field, and is refused as a click is", async ({ page }) => {
  await openEditor(page);
  // A new, empty second hop still needs its host and username.
  await page.locator(id("jump-host-add-hop")).click();
  const hopField = page.locator(id(HOP_FIELD));
  await hopField.scrollIntoViewIfNeeded();
  await hopField.click();
  await page.keyboard.press(SAVE_KEY);
  await expect(page.locator(id("connection-editor-blocked"))).toContainText(/still needed/i);
  await expect(page.locator(id("jump-host-section"))).toHaveCount(1);

  await page.locator(id("jump-host-remove-1")).click();
  await hopField.click();
  await page.keyboard.press(SAVE_KEY);
  await expect(page.locator(id("jump-host-section"))).toHaveCount(0);
});
