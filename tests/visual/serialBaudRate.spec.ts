/**
 * #6931: the serial baud rate — the editor's picker with every common rate and
 * "Custom…", a custom rate typed in, and the status-bar chip's menu that
 * switches an open tab's rate and offers to save it — on a direct tab and on an
 * agent-hosted one, which saves to its agent definition (#6945). Each at the default and
 * the minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts serialBaudRate --workers=1`.
 * The shots land in `test-results/screens/serial-baud/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "@playwright/test";

import { boot, CAPTURE_THEMES, CAPTURE_WINDOWS, CaptureSet, id, store } from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";

/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const EDITOR = '.connection-editor:not([style*="display: none"])';

const serial = (name: string, baudRate: string) => ({
  id: `Work/${name}`,
  name,
  folderId: "Work",
  config: {
    type: "serial",
    config: {
      port: "/dev/ttyUSB0",
      baudRate,
      dataBits: "8",
      stopBits: "1",
      parity: "none",
      flowControl: "none",
    },
  },
});

const BENCH = serial("Bench console", "115200");
const CUSTOM = serial("Odd modem", "1843200");

const STATES = {
  "editor-list": "Pick a serial baud rate: are all the common rates there, and Custom…?",
  "editor-custom": "A serial connection with a rate outside the list: is it shown, and editable?",
  "chip-menu":
    "Switch an open serial tab's baud rate from the status bar: which rate is it on, and can the switched rate be saved?",
  "chip-menu-agent":
    "Switch an agent-hosted serial tab's baud rate from the status bar: which rate is it on, and can the switched rate be saved to the agent's connection?",
} as const;

const CAPTURES = new CaptureSet("serial-baud", STATES);

/** A serial connection saved on the lab agent (#6945), at 115200. */
const AGENT_LAB = "agent-lab";
const AGENT_UART = {
  id: "agent-def-uart",
  name: "Lab UART",
  sessionType: "serial",
  config: { port: "/dev/ttyAMA0", baudRate: "115200" },
  persistent: false,
  folderId: null,
};

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  extraConnections: [BENCH, CUSTOM],
  agentDefinitions: { [AGENT_LAB]: [AGENT_UART] },
  answers: {
    list_serial_ports: ["/dev/ttyUSB0", "/dev/ttyACM0"],
    list_serial_port_infos: [
      { path: "/dev/ttyACM0", description: "Arduino Uno" },
      { path: "/dev/ttyUSB0", description: "FT232R USB UART" },
    ],
    // The open port was switched to 921600, the connection stores 115200.
    get_serial_line_state: { dtr: true, rts: true, rtsFlowControlled: false, baudRate: 921600 },
  },
};

test.beforeAll(() => CAPTURES.writeIndex());

/** Open a seeded connection's editor, scrolled to its Baud rate field. */
async function openEditor(page: Page, connectionId: string): Promise<void> {
  await store(page, "openConnectionEditorTab", connectionId);
  const field = page.locator(`${EDITOR} ${id("dynamic-field-baudRate")}`);
  await field.waitFor();
  await field.evaluate((el) => el.scrollIntoView({ block: "center" }));
}

/** Open a connected serial terminal tab on the bench connection. */
async function openSerialTab(page: Page): Promise<void> {
  await page.evaluate(
    ({ config, connectionId }) => {
      window.__visual.store.getState().addTab("Bench console", "serial", config as never, {
        contentType: "terminal",
        sessionId: "serial-1",
        connectionId,
      });
    },
    { config: BENCH.config, connectionId: BENCH.id }
  );
}

/** Open a connected serial tab on the lab agent's definition, as the agent tree does. */
async function openAgentSerialTab(page: Page): Promise<void> {
  await page.evaluate(
    ({ agentId, def }) => {
      window.__visual.store.getState().addTab(
        def.name,
        "remote-session",
        {
          type: "remote-session",
          config: {
            agentId,
            sessionType: "serial",
            ...def.config,
            persistent: false,
            title: def.name,
            definitionId: def.id,
          },
        } as never,
        { contentType: "terminal", sessionId: "agent-serial-1" }
      );
    },
    { agentId: AGENT_LAB, def: AGENT_UART }
  );
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`serial baud rate at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("editor picker and the chip's live switch", async ({ page }) => {
        await boot(page, SCENARIO, theme);

        await openEditor(page, BENCH.id);
        await page.locator(`${EDITOR} ${id("field-baudRate")}`).click();
        const list = page.locator(id("field-baudRate-listbox"));
        await expect(list).toBeVisible();
        await expect(list.getByRole("option", { name: "Custom…" })).toBeAttached();
        await CAPTURES.shoot(page, "editor-list", win, theme, "body");
        await page.keyboard.press("Escape");

        await openEditor(page, CUSTOM.id);
        await expect(page.locator(`${EDITOR} ${id("field-baudRate-custom")}`)).toHaveValue(
          "1843200"
        );
        // The custom rate has a label of its own, with its unit (#9105).
        await expect(page.locator(`${EDITOR} ${id("field-baudRate-custom-label")}`)).toHaveText(
          "Custom baud rate (bit/s)"
        );
        await CAPTURES.shoot(page, "editor-custom", win, theme, EDITOR);

        await openSerialTab(page);
        const chip = page.locator(id("status-bar-serial"));
        await expect(chip).toContainText("921600");
        await chip.click();
        await expect(page.locator(id("status-bar-serial-baud-save"))).toBeVisible();
        await CAPTURES.shoot(page, "chip-menu", win, theme, "body");
        await page.keyboard.press("Escape");

        await openAgentSerialTab(page);
        const agentChip = page.locator(id("status-bar-serial"));
        await expect(agentChip).toContainText("ttyAMA0 · 921600");
        await agentChip.click();
        await expect(page.locator(id("status-bar-serial-baud-save"))).toContainText(
          "Save 921600 baud to the connection"
        );
        await CAPTURES.shoot(page, "chip-menu-agent", win, theme, "body");
      });
    });
  }
}
