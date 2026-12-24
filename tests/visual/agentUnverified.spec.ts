/**
 * #7880: an agent installed from a binary termiHub could not check carries a
 * warning mark on its row (#8251), and the row offers the fix while connected:
 * "Replace with verified agent…" first in its context menu and its "…" menu
 * (#8468), which opens setup on the verified GitHub download. Each at the
 * default and the minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts agentUnverified.spec --workers=1`.
 * The shots land in `test-results/screens/agent-unverified/`, named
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
  showSidebar,
} from "./captureKit";

const AGENT = "agent-lab";
const MENU = "[role=menu]";
const DIALOG = "[role=dialog]";

const STATES = {
  row: "A connected agent installed from an unverified file: is the badge on its row?",
  "context-menu": "Right-click the unverified agent: is there a way to get a verified agent?",
  "more-menu": "Open the unverified agent's … menu: is there a way to get a verified agent?",
  "replace-dialog":
    "Replace the unverified agent: does setup open on the verified download and say so?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("agent-unverified", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

/** Boot with the lab agent marked Unverified, the Connections view showing. */
async function bootUnverified(page: Page, theme: string): Promise<void> {
  await boot(page, { choiceHelp: true, unverifiedAgent: true }, theme);
  await showSidebar(page, "connections");
  // The row's one warning mark says it (#8251).
  await expect(page.locator(id(`agent-state-${AGENT}`))).toHaveAttribute("data-mark", "warning");
}

/** The fix for the row's warning leads the open menu (#8468). */
async function expectReplaceFirst(page: Page, testId: string): Promise<void> {
  const first = page.locator(`${MENU} [role=menuitem]`).first();
  await expect(first).toHaveAttribute("data-testid", testId);
  await expect(first).toHaveText("Replace with verified agent…");
}

async function openContextMenu(page: Page): Promise<void> {
  await page.locator(id(`agent-header-${AGENT}`)).click({ button: "right" });
  await expectReplaceFirst(page, "context-agent-replace-unverified");
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`unverified agent at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      for (const state of Object.keys(STATES) as State[]) {
        test(state, async ({ page }) => {
          await bootUnverified(page, theme);
          let root = `${id("sidebar")}`;
          switch (state) {
            case "row":
              await expect(page.locator(id(`agent-state-${AGENT}`))).toHaveAttribute(
                "aria-label",
                /Replace it with a verified agent from the row menu/
              );
              break;
            case "context-menu":
              await openContextMenu(page);
              root = MENU;
              break;
            case "more-menu":
              // The row's actions show on hover or focus; open from the keyboard.
              await page.locator(id(`agent-more-${AGENT}`)).focus();
              await page.keyboard.press("Enter");
              await expectReplaceFirst(page, `agent-replace-unverified-${AGENT}`);
              root = MENU;
              break;
            case "replace-dialog":
              await openContextMenu(page);
              await page.locator(id("context-agent-replace-unverified")).click();
              await page.locator(id("password-prompt-input")).fill("secret");
              await page.locator(id("password-prompt-connect")).click();
              await expect(page.locator(id("agent-setup-replace-description"))).toBeVisible();
              await expect(page.locator(id("agent-setup-source-github"))).toHaveAttribute(
                "aria-checked",
                "true"
              );
              await expect(page.locator(id("agent-setup-source-github-trust"))).toHaveText(
                "Signed by termiHub; checked before install"
              );
              await expect(page.locator(id("agent-setup-submit"))).toHaveText("Replace");
              root = DIALOG;
              break;
          }
          if (state === "row") await restPointer(page);
          await CAPTURES.shoot(page, state, win, theme, root);
        });
      }
    });
  }
}
