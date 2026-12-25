/**
 * #7110: serial local echo and the line ending, from the tab — the editor's
 * "Local echo" switch, the "…" menu's "Echo input locally" row (#8743) and
 * Line ending submenu with "Save … to the connection", and the echoed
 * keystrokes on a device that does not echo. Each at the default and the
 * minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts serialEchoLineEnding --workers=1`.
 * The shots land in `test-results/screens/serial-echo/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  store,
} from "./captureKit";
import { VISUAL_SESSION_ID } from "./harness/interactionIds";
import type { VisualScenario } from "./harness/mockBackend";

/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const EDITOR = '.connection-editor:not([style*="display: none"])';

/** A modem that does not echo, saved with local echo on and CR as its line ending. */
const MODEM = {
  id: "Work/LTE modem",
  name: "LTE modem",
  folderId: "Work",
  config: {
    type: "serial",
    config: {
      port: "/dev/ttyUSB2",
      baudRate: "115200",
      dataBits: "8",
      stopBits: "1",
      parity: "none",
      flowControl: "none",
      localEcho: true,
    },
  },
  terminalOptions: { lineEnding: "cr" },
};

const STATES = {
  editor:
    "Set up a serial connection to a device that does not echo: can I turn on local echo, and does it say when to leave it off?",
  echoed:
    "Type an AT command into a modem that does not echo: do I see what I typed, and does Enter start a new line?",
  menu: "Change how the open serial tab shows and sends what I type: is local echo on, and which line ending does Enter send?",
  "line-ending":
    "Switch the open serial tab's line ending: which one is it on, and can the switched one be saved to the connection?",
} as const;

const CAPTURES = new CaptureSet("serial-echo", STATES);

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  terminal: true,
  extraConnections: [MODEM],
  answers: {
    list_serial_ports: ["/dev/ttyUSB2"],
    list_serial_port_infos: [{ path: "/dev/ttyUSB2", description: "Quectel EC25 modem" }],
    get_serial_line_state: { dtr: true, rts: true, rtsFlowControlled: false, baudRate: 115200 },
  },
};

test.beforeAll(() => CAPTURES.writeIndex());

/** Open the modem's editor, scrolled to its Local echo switch. */
async function openEditor(page: Page): Promise<void> {
  await store(page, "openConnectionEditorTab", MODEM.id);
  const field = page.locator(`${EDITOR} ${id("dynamic-field-localEcho")}`);
  await field.waitFor();
  await field.evaluate((el) => el.scrollIntoView({ block: "center" }));
}

/** Open a connected terminal tab on the modem connection, as the sidebar does. */
async function openModemTab(page: Page): Promise<void> {
  await page.evaluate(
    ({ config, connectionId, terminalOptions }) => {
      window.__visual.store.getState().addTab("LTE modem", "serial", config as never, {
        contentType: "terminal",
        connectionId,
        terminalOptions: terminalOptions as never,
      });
    },
    { config: MODEM.config, connectionId: MODEM.id, terminalOptions: MODEM.terminalOptions }
  );
  await page.waitForFunction(() => (window.__VISUAL_INVOKED__ ?? []).includes("create_connection"));
  await expect(page.locator(id("status-bar-serial"))).toContainText("115200");
}

/** Type into the focused terminal, then show the modem's (non-echoed) answer. */
async function typeAtCommand(page: Page): Promise<void> {
  await page.locator(".xterm-helper-textarea").first().focus();
  await page.keyboard.type("ATI");
  await page.keyboard.press("Enter");
  await page.evaluate(
    ([sid, data]) => window.__visual.emit("terminal-output", { session_id: sid, data: btoa(data) }),
    [VISUAL_SESSION_ID, "Quectel\r\nEC25\r\nRevision: EC25EFAR06A06M4G\r\n\r\nOK\r\n"] as const
  );
}

/** The terminal's screen lines, read from its xterm, joined with line feeds. */
function screenText(page: Page): Promise<string> {
  return page.evaluate(() => {
    type Line = { translateToString: (trim: boolean) => string };
    type Xterm = { buffer: { active: { length: number; getLine: (i: number) => Line } } };
    const el = document.querySelector('[data-testid^="terminal-renderer-"]') as
      | (Element & { _xtermInstance?: Xterm })
      | null;
    const buf = el?._xtermInstance?.buffer.active;
    if (!buf) return "";
    const lines: string[] = [];
    for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? "");
    return lines.join("\n");
  });
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`serial echo and line ending at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("editor switch, echoed input and the tab's serial menu", async ({ page }) => {
        await boot(page, SCENARIO, theme);

        await openEditor(page);
        await expect(page.locator(`${EDITOR} ${id("dynamic-field-localEcho")}`)).toContainText(
          "Local echo"
        );
        await CAPTURES.shoot(page, "editor", win, theme, EDITOR);

        await openModemTab(page);
        await typeAtCommand(page);
        await expect.poll(() => screenText(page)).toContain("ATI\nQuectel");
        await restPointer(page);
        await CAPTURES.shoot(page, "echoed", win, theme, "body");

        await page.locator(id("terminal-view-more-actions")).click();
        const echoRow = page.locator(id("terminal-view-serial-local-echo"));
        await expect(echoRow).toHaveAttribute("aria-checked", "true");
        await expect(echoRow).toContainText("Echo input locally");
        await expect(page.locator(id("terminal-view-serial-line-ending"))).toContainText(
          "Line ending: CR"
        );
        await CAPTURES.shoot(page, "menu", win, theme, "[role=menu]");

        // Switch to CR+LF, then reopen the submenu: the save row appears.
        await page.locator(id("terminal-view-serial-line-ending")).click();
        await page.locator(id("terminal-view-line-ending-crlf")).click();
        await page.locator(id("terminal-view-more-actions")).click();
        await page.locator(id("terminal-view-serial-line-ending")).click();
        await expect(page.locator(id("terminal-view-line-ending-save"))).toContainText(
          "Save the CR+LF line ending to the connection"
        );
        await expect(page.locator(id("terminal-view-line-ending-crlf"))).toHaveAttribute(
          "aria-checked",
          "true"
        );
        await CAPTURES.shoot(page, "line-ending", win, theme, "body");
      });
    });
  }
}
