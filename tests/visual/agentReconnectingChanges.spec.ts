/**
 * #7346: what an agent that is reconnecting offers. The backend refuses every
 * change on its host while the link is down, so the Remote Agents tree
 * disables those actions and says why in the first line of its row menus (the
 * file browser's row menus carry the same line; the harness hosts no agent
 * session, so those are covered by FileBrowser.agent-session.test.tsx).
 * Captured at 800x600 and 1280x800, in dark and light; screenshots land in
 * screens/agent-reconnecting-changes/.
 */

import { expect, test, type Page } from "@playwright/test";

import { boot, CAPTURE_THEMES, CAPTURE_WINDOWS, CaptureSet, id, showSidebar } from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";

const MENU = "[role=menu]";
const AGENT = "agent-lab";
const REASON = "The agent is reconnecting. Changes are available again once it is connected.";

const STATES = {
  "tree-connection-menu":
    "Right-click a saved connection on an agent that is reconnecting: which actions work now, and why not the rest?",
  "tree-folder-menu":
    "Right-click a folder on an agent that is reconnecting: is it clear why nothing can be changed?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("agent-reconnecting-changes", STATES);

/** The lab agent, reconnecting, with a folder and two saved connections. */
const SCENARIO: VisualScenario = {
  populated: true,
  agentsView: {
    agents: [
      {
        id: AGENT,
        name: "Raspberry Pi in the lab",
        config: { host: "lab.example.com", port: 22, username: "ops", authMethod: "password" },
        agentSettings: {},
        isExpanded: true,
        connectionState: "reconnecting",
      },
    ],
    sessions: {},
    definitions: {
      [AGENT]: [
        {
          id: "def-uart",
          name: "UART console",
          sessionType: "shell",
          config: {},
          persistent: false,
          folderId: null,
        },
      ],
    },
    folders: {
      [AGENT]: [{ id: "f-racks", name: "Bench racks", parentId: null, isExpanded: false }],
    },
  },
};

async function expectDisabled(page: Page, testIds: string[]): Promise<void> {
  for (const testId of testIds) {
    await expect(page.locator(id(testId)), testId).toHaveAttribute("aria-disabled", "true");
  }
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`a reconnecting agent's changes at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });
      test.beforeAll(() => CAPTURES.writeIndex());

      test("the Remote Agents tree disables changes and says why", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await showSidebar(page, "connections");

        await page.locator(id("agent-definition-def-uart")).click({ button: "right" });
        await expect(page.locator(id("agent-reconnecting-menu-note"))).toHaveText(REASON);
        await expectDisabled(page, [
          "context-agent-def-edit",
          "context-agent-def-rename",
          "context-agent-def-duplicate",
          "context-agent-def-move-folder",
          "context-agent-def-delete",
        ]);
        await CAPTURES.shoot(page, "tree-connection-menu", win, theme, MENU);
        await page.keyboard.press("Escape");

        await page.locator(id("agent-folder-toggle-f-racks")).click({ button: "right" });
        await expect(page.locator(id("agent-reconnecting-menu-note"))).toHaveText(REASON);
        await expectDisabled(page, [
          "context-agent-folder-new-connection",
          "context-agent-folder-new-subfolder",
          "context-agent-folder-rename",
          "context-agent-folder-move-folder",
          "context-agent-folder-delete",
        ]);
        await CAPTURES.shoot(page, "tree-folder-menu", win, theme, MENU);
      });
    });
  }
}
