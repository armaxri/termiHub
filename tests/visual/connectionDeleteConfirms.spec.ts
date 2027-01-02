/**
 * #10239: the Connections tree's delete confirms and inline New folder row
 * that no other spec captures (connectionDeleteUndo.spec.ts shows the bulk
 * delete's Undo toast and the tunnel-referenced confirm):
 *
 * - the single delete confirm of a connection others depend on: a jump host
 *   for another connection, the trigger of an automation, and opened by a
 *   saved workspace (#941, #7159, #8957);
 * - the folder delete confirm, which says where its connections move (#7909);
 * - the inline New folder row refusing a name that a folder beside it has.
 *
 * Each at the default and the minimum window, in dark and light, audited for
 * layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts connectionDeleteConfirms --workers=1`.
 * The shots land in `test-results/screens/connection-delete-confirms/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "./visualTest";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  showSidebar,
} from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";

const CONFIRM = id("confirm-delete-dialog");
const SIDEBAR = id("sidebar");

const FOLDER = { id: "Lab", name: "Lab", parentId: null, isExpanded: true };
const BASTION = "Lab/bastion";

/** An SSH connection in the Lab folder, optionally behind the saved bastion. */
const ssh = (name: string, host: string, viaBastion = false) => ({
  id: `Lab/${name}`,
  name,
  folderId: FOLDER.id,
  config: {
    type: "ssh",
    config: {
      host,
      port: 22,
      username: "ops",
      authMethod: "agent",
      ...(viaBastion ? { proxyJump: [{ connectionId: BASTION }] } : {}),
    },
  },
});

const STAMP = "2026-12-19T12:00:00Z";

const SCENARIO: VisualScenario = {
  populated: true,
  extraFolders: [FOLDER],
  extraConnections: [ssh("bastion", "bastion.lab.example"), ssh("app", "app.internal", true)],
  automationData: {
    automations: [
      {
        id: "wf-lab-motd",
        name: "Show the lab notice",
        tags: [],
        steps: [{ kind: "send-command", command: "cat /etc/motd" }],
        triggers: [{ kind: "on-connect", connectionIds: [BASTION] }],
        createdAt: STAMP,
        updatedAt: STAMP,
      },
    ],
  },
  answers: {
    get_workspaces: [
      { id: "ws-lab", name: "Lab morning", connectionCount: 2, connectionRefs: [BASTION] },
    ],
  },
};

type State = "referenced-confirm" | "folder-confirm" | "new-folder-duplicate";

const STATES: Record<State, string> = {
  "referenced-confirm":
    "Delete a connection that another connection, an automation and a workspace use: what breaks?",
  "folder-confirm":
    "Delete a folder that holds two connections: are they deleted too, and where do they go?",
  "new-folder-duplicate":
    "Name a new folder after one that exists: is it clear why it is refused, and where?",
};

const CAPTURES = new CaptureSet("connection-delete-confirms", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

const row = (connectionId: string) => id(`connection-item-${connectionId}`);

/** Boot into the Connections view with the Lab folder's rows shown. */
async function openConnections(page: Page, theme: string): Promise<void> {
  await boot(page, SCENARIO, theme);
  await showSidebar(page, "connections");
  await page.locator(row(BASTION)).waitFor();
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`connection delete confirms at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("a referenced connection's delete names what depends on it", async ({ page }) => {
        await openConnections(page, theme);
        await page.locator(row(BASTION)).click({ button: "right" });
        await page.locator(id("context-connection-delete")).click();

        const dialog = page.locator(CONFIRM);
        await expect(dialog).toContainText("bastion");
        await expect(dialog).toContainText(
          "This connection is used as a jump host by 1 other connection: “app”."
        );
        await expect(dialog).toContainText("Show the lab notice");
        await expect(dialog).toContainText("Workspace “Lab morning” opens it.");
        // A referenced delete always asks: no "Don't ask again" (#7909).
        await expect(page.locator(id("confirm-delete-dont-ask-again"))).toHaveCount(0);
        await restPointer(page);
        await CAPTURES.shoot(page, "referenced-confirm", win, theme, CONFIRM);
      });

      test("a folder's delete says where its connections move", async ({ page }) => {
        await openConnections(page, theme);
        await page.locator(id(`folder-toggle-${FOLDER.id}`)).click({ button: "right" });
        await page.locator(id("context-folder-delete")).click();

        const dialog = page.locator(CONFIRM);
        await expect(dialog).toContainText("Lab");
        await expect(dialog).toContainText("Its 2 connections will move to the top level.");
        await restPointer(page);
        await CAPTURES.shoot(page, "folder-confirm", win, theme, CONFIRM);
      });

      test("the inline New folder row refuses a name a folder beside it has", async ({ page }) => {
        await openConnections(page, theme);
        await page.locator(id("connection-list-new-menu")).click();
        await page.locator(id("connection-list-new-folder")).click();
        const input = page.locator(id("inline-folder-name-input"));
        await expect(input).toBeFocused();
        await input.fill(FOLDER.name);
        await page.keyboard.press("Enter");

        // The reason shows under the row, tied to the field; the row stays open.
        const error = page.locator(id("inline-folder-error"));
        await expect(error).toBeVisible();
        await expect(error).toContainText(FOLDER.name);
        await expect(input).toHaveAttribute("aria-invalid", "true");
        await expect(input).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
        await expect(input).toBeFocused();
        await restPointer(page);
        await CAPTURES.shoot(page, "new-folder-duplicate", win, theme, SIDEBAR);
      });
    });
  }
}
