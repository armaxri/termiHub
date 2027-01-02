/**
 * #9892: Edit agent connection, a connection saved on a remote agent. Its Type
 * stays locked, and the field's line says why in place, with "New connection
 * on <agent>" for another type. #10234: a new agent connection names its agent
 * in the tab and in a Run on row under Type, within the first screen. At the
 * default and the minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts agentConnectionEditor --workers=1`.
 * The shots land in `test-results/screens/agent-connection-editor/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test } from "./visualTest";

import { boot, CAPTURE_THEMES, CAPTURE_WINDOWS, CaptureSet, id, store } from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";

/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const EDITOR = '.connection-editor:not([style*="display: none"])';

const STATES = {
  new: "Set up a new connection on an agent: which agent will it run on?",
  "edit-type-locked":
    "Edit a connection saved on an agent: why can't I change its type, and how do I get another type?",
} as const;

const CAPTURES = new CaptureSet("agent-connection-editor", STATES);

const AGENT_LAB = "agent-lab";
const AGENT_LAB_NAME = "Raspberry Pi in the lab behind the office firewall";
const AGENT_SHELL = {
  id: "agent-def-shell",
  name: "Lab shell",
  sessionType: "shell",
  config: { shell: "bash" },
  persistent: false,
  folderId: null,
};

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  agentDefinitions: { [AGENT_LAB]: [AGENT_SHELL] },
  agentConnectionTypes: true,
};

test.beforeAll(() => CAPTURES.writeIndex());

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`agent connection editor at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("a new agent connection names its agent in the tab and Run on", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await store(page, "openAgentDefinitionEditorTab", AGENT_LAB, "new");

        await expect(
          page.getByRole("tab", { name: `New connection on ${AGENT_LAB_NAME}` })
        ).toBeVisible();
        const runOn = page.locator(`${EDITOR} ${id("connection-editor-run-on")}`);
        await expect(runOn).toContainText(`Agent · ${AGENT_LAB_NAME}`);
        await expect(runOn).toBeDisabled();
        // The agent is named within the first screen, without scrolling.
        await expect(runOn).toBeInViewport();
        await CAPTURES.shoot(page, "new", win, theme, EDITOR);
      });

      test("a saved agent connection's locked Type says why", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await store(page, "openAgentDefinitionEditorTab", AGENT_LAB, AGENT_SHELL.id);

        const note = page.locator(`${EDITOR} ${id("connection-editor-agent-type-locked")}`);
        await expect(note).toContainText("A saved connection keeps its type.");
        await expect(
          page.locator(`${EDITOR} ${id("connection-editor-agent-type-locked-new")}`)
        ).toHaveText(`New connection on ${AGENT_LAB_NAME}`);
        const type = page.locator(`${EDITOR} ${id("connection-editor-type-select")}`);
        await expect(type).toBeDisabled();
        // The locked select still names the saved type.
        await expect(type).toContainText("Local shell");
        await CAPTURES.shoot(page, "edit-type-locked", win, theme, EDITOR);
      });
    });
  }
}
