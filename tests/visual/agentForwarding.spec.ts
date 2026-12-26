/**
 * #6966: SSH agent forwarding says what it risks and when it did nothing.
 *
 * - The editor's "Forward SSH agent" toggle carries a warning line: anyone
 *   with admin rights on the host can use the forwarded keys.
 * - An SSH tab with forwarding on, on a computer with no SSH agent running,
 *   shows a strip with "Set up SSH agent" above the live terminal.
 * - While forwarding is requested, the SSH chip's tooltip says "Agent forwarded".
 *
 * Each at the default and the minimum window, in dark and light, audited for
 * layout. The backend's answer is mocked: no real SSH agent is consulted.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts agentForwarding --workers=1`.
 * The shots land in `test-results/screens/agent-forwarding/`.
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
import type { VisualScenario } from "./harness/mockBackend";

/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const EDITOR = '.connection-editor:not([style*="display: none"])';

const SSH_CONFIG = {
  host: "build.example.com",
  port: 22,
  username: "alice",
  authMethod: "agent",
  forwardAgent: true,
};

const SSH_ROW = {
  id: "Work/Build host",
  name: "Build host",
  folderId: "Work",
  config: { type: "ssh", config: SSH_CONFIG },
};

const STATES = {
  "editor-risk-line":
    "Edit an SSH connection with agent forwarding on: is the risk of turning it on clear?",
  "no-agent-notice":
    "An SSH session with agent forwarding on, but no SSH agent runs on this computer: is it clear why onward SSH will fail, and how to fix it?",
} as const;

const CAPTURES = new CaptureSet<keyof typeof STATES>("agent-forwarding", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

/** Open an SSH terminal tab with forwarding on and wait for its pane. */
async function openSshTab(page: Page): Promise<void> {
  await page.evaluate(
    ([config]) =>
      window.__visual.store
        .getState()
        .addTab(
          "Build host",
          "ssh",
          { type: "ssh", config },
          { contentType: "terminal", connectionId: "Work/Build host" }
        ),
    [SSH_CONFIG] as const
  );
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`agent forwarding at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("the editor states the risk under the toggle", async ({ page }) => {
        const scenario: VisualScenario = { builtinTypes: true, extraConnections: [SSH_ROW] };
        await boot(page, scenario, theme);
        await store(page, "openConnectionEditorTab", SSH_ROW.id);
        // The toggle sits beside X11 forwarding in the collapsed Advanced group (#8890).
        await page.locator(`${EDITOR} ${id("form-group-advanced-toggle")}`).click();
        const section = page.locator(
          `${EDITOR} ${id("form-group-advanced-content")} ${id("ssh-agent-forwarding-section")}`
        );
        await section.waitFor();
        const risk = section.locator(id("connection-editor-forward-agent-risk"));
        await expect(risk).toContainText(
          "Anyone with admin rights on this host can use your keys while you're connected."
        );
        await expect(section.locator(id("connection-editor-forward-agent"))).toHaveAttribute(
          "aria-checked",
          "true"
        );
        await section.evaluate((el) => {
          (document.activeElement as HTMLElement | null)?.blur();
          el.scrollIntoView({ block: "center" });
        });
        await restPointer(page);
        await CAPTURES.shoot(page, "editor-risk-line", win, theme, EDITOR);
      });

      test("a session without a local agent shows the notice", async ({ page }) => {
        const scenario: VisualScenario = {
          terminal: true,
          answers: { get_ssh_agent_forwarding: "noLocalAgent" },
        };
        await boot(page, scenario, theme);
        await openSshTab(page);
        const strip = page.locator(id("agent-forwarding-strip"));
        await strip.waitFor();
        await expect(strip).toContainText("Agent forwarding is on, but no SSH agent is running");
        await expect(strip.locator(id("agent-forwarding-setup-btn"))).toHaveText(
          "Set up SSH agent"
        );
        await restPointer(page);
        await CAPTURES.shoot(page, "no-agent-notice", win, theme, ".terminal-container", [
          {
            kind: "clipped-control",
            match: /terminal-input-tab-/,
            why: "the terminal's keyboard input is a 0px off-screen textarea by design",
          },
        ]);
        await strip.locator(id("agent-forwarding-dismiss-btn")).click();
        await expect(strip).toHaveCount(0);
      });
    });
  }
}

test("the SSH chip's tooltip says Agent forwarded while it is requested", async ({ page }) => {
  const scenario: VisualScenario = {
    terminal: true,
    answers: { get_ssh_agent_forwarding: "requested" },
  };
  await boot(page, scenario, "dark");
  await openSshTab(page);
  await expect(page.locator(id("status-bar-ssh"))).toHaveAttribute(
    "data-tooltip",
    /Agent forwarded/
  );
  await expect(page.locator(id("agent-forwarding-strip"))).toHaveCount(0);
});
