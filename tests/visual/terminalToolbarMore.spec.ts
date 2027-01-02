/**
 * #10233: the terminal toolbar's "…" menu beyond the one-panel case that
 * `maximizedPanel` captures.
 *
 * - In a split the menu adds Merge panels and Even out panels. With session
 *   logging on and an automation running, it shows the logging check and the
 *   run's Stop row.
 * - On a connected serial tab it adds that tab's line rows (Send break, DTR,
 *   RTS, local echo, line ending, baud rate).
 *
 * Each at the default and the minimum window, in dark and light, audited for
 * layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts terminalToolbarMore --workers=1`.
 * The shots land in `test-results/screens/terminal-toolbar-more/`.
 */

import { expect, test, type Page } from "./visualTest";

import { boot, CAPTURE_THEMES, CAPTURE_WINDOWS, CaptureSet, id, settle } from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";
import { parkPointer } from "./parkPointer";

const STATES = {
  split:
    "The … menu with two panels, logging on and an automation running: does it fit, can a mouse user find Merge panels and Even out panels, and the run's Stop?",
  serial:
    "The … menu on a connected serial tab: does it fit, and are the line's rows (break, DTR, RTS, echo, line ending, baud rate) easy to tell from the session rows?",
} as const;

const CAPTURES = new CaptureSet<keyof typeof STATES>("terminal-toolbar-more", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

/** A device on a serial line, saved as a connection. */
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
    },
  },
};

const SERIAL_SCENARIO: VisualScenario = {
  builtinTypes: true,
  terminal: true,
  extraConnections: [MODEM],
  answers: {
    list_serial_ports: ["/dev/ttyUSB2"],
    list_serial_port_infos: [{ path: "/dev/ttyUSB2", description: "Quectel EC25 modem" }],
    get_serial_line_state: { dtr: true, rts: true, rtsFlowControlled: false, baudRate: 115200 },
  },
};

/** Open the toolbar's "…" menu and wait for it. */
async function openMore(page: Page): Promise<void> {
  await page.locator(id("terminal-view-more-actions")).click();
  await page.locator(id("terminal-view-more-menu")).waitFor();
}

/**
 * Two panels, one local terminal each; the second one is active, logs its
 * output and runs a key playback.
 */
async function openSplit(page: Page, theme: string): Promise<void> {
  await boot(page, { terminal: true }, theme);
  await page.evaluate(() => {
    const s = () => window.__visual.store.getState();
    const local = { type: "local", config: {} };
    s().addTab("api", "local", local, { contentType: "terminal" });
    s().splitPanel("horizontal");
    s().addTab("worker", "local", local, { contentType: "terminal" });
  });
  await expect(page.locator("[data-testid^='tab-close-']")).toHaveCount(2);
  await page.locator(id("terminal-view-more-actions")).waitFor();

  // Logging on, from the menu as a user turns it on.
  await expect(async () => {
    if ((await page.locator(id("terminal-view-toggle-logging")).count()) === 0) {
      await page.locator(id("terminal-view-more-actions")).click();
    }
    await page.locator(id("terminal-view-toggle-logging")).click({ timeout: 1000 });
    await page.locator(id("terminal-view-active-logging")).waitFor({ timeout: 1000 });
  }).toPass();
  // Its toast is not what the shot is about.
  await page.locator(".th-toast [data-close-button]").first().click();
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  // Both panels in view: at the minimum window the sidebar opens over them.
  await page.locator(id("terminal-view-toggle-sidebar")).click();
  await expect(page.locator(id("terminal-view-toggle-sidebar"))).toHaveAttribute(
    "aria-pressed",
    "false"
  );

  // A playback under way in the active terminal, as the store shows it.
  await page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll("[data-testid^='tab-close-']"));
    const tabId = tabs[tabs.length - 1].getAttribute("data-testid")!.replace("tab-close-", "");
    window.__visual.store.setState({
      macroPlayback: { macroId: "keys", macroName: "Deploy staging", tabId, total: 12, played: 5 },
    });
  });
  await page.locator(id("terminal-view-active-playback")).waitFor();
  await settle(page);
}

/** One connected serial terminal on the modem connection, as the sidebar opens it. */
async function openSerial(page: Page, theme: string): Promise<void> {
  await boot(page, SERIAL_SCENARIO, theme);
  await page.evaluate(
    ({ config, connectionId }) => {
      window.__visual.store.getState().addTab("LTE modem", "serial", config as never, {
        contentType: "terminal",
        connectionId,
      });
    },
    { config: MODEM.config, connectionId: MODEM.id }
  );
  await page.waitForFunction(() => (window.__VISUAL_INVOKED__ ?? []).includes("create_connection"));
  await expect(page.locator(id("status-bar-serial"))).toContainText("115200");
  await settle(page);
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`terminal toolbar … menu at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("in a split: Merge, Even out, logging and the run's Stop", async ({ page }) => {
        await openSplit(page, theme);
        await openMore(page);
        const menu = page.locator(id("terminal-view-more-menu"));
        await expect(menu.locator(id("terminal-view-maximize-panel"))).toContainText(
          "Maximize panel"
        );
        await expect(menu.locator(id("terminal-view-merge-panel"))).toContainText("Merge panels");
        await expect(menu.locator(id("terminal-view-even-out-panels"))).toContainText(
          "Even out panels"
        );
        await expect(menu.locator(id("terminal-view-toggle-logging"))).toHaveAttribute(
          "aria-checked",
          "true"
        );
        const run = menu.locator(id("terminal-view-run-automation"));
        await expect(run).toHaveAttribute("data-active", "true");
        await expect(run).toContainText("Stop");
        await expect(run).toContainText("Deploy staging");
        await parkPointer(page);
        await CAPTURES.shoot(page, "split", win, theme, id("terminal-view-more-menu"));
      });

      test("on a serial tab: the line's rows", async ({ page }) => {
        await openSerial(page, theme);
        await openMore(page);
        const menu = page.locator(id("terminal-view-more-menu"));
        for (const row of [
          "terminal-view-serial-dtr",
          "terminal-view-serial-rts",
          "terminal-view-serial-local-echo",
          "terminal-view-serial-line-ending",
          "terminal-view-serial-baud",
        ]) {
          await expect(menu.locator(id(row))).toBeVisible();
        }
        await expect(menu.locator(id("terminal-view-run-automation"))).toBeVisible();
        await parkPointer(page);
        await CAPTURES.shoot(page, "serial", win, theme, id("terminal-view-more-menu"));
      });
    });
  }
}
