/**
 * #7249: the agent setup tab once the setup installed the agent. Its strip
 * offers Connect as the primary action, with Close tab beside it, instead of
 * saying to connect "from the sidebar". #7326: a setup that failed offers Set up
 * again before Close tab, and an installed agent that is already reconnecting
 * says so instead of "ready to connect", in amber rather than green (#7546).
 * At the default and the minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts agentSetupTab.spec --workers=1`.
 * The shots land in `test-results/screens/agent-setup-tab/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "@playwright/test";

import { boot, CAPTURE_THEMES, CAPTURE_WINDOWS, CaptureSet, id, restPointer } from "./captureKit";

const STRIP = id("terminal-disconnect-overlay");

const STATES = {
  installed: "The agent setup finished: how do I connect the agent I just installed?",
  failed: "The agent setup failed: how do I try again without losing what went wrong?",
  reconnecting: "The agent is installed and already reconnecting: what is it doing now?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("agent-setup-tab", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

/** Set up the edge agent and let its setup report `step` (the agent installed, or a failure). */
async function installAgent(
  page: Page,
  step: "installed" | "failed" = "installed",
  message = "Agent installed"
): Promise<void> {
  await page.evaluate(() => {
    const s = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (s.sidebarView !== "connections") s.setSidebarView("connections");
  });
  await page.locator(id("agent-header-agent-edge")).click({ button: "right" });
  await page.locator(id("context-agent-setup")).click();
  await page.locator(id("password-prompt-input")).fill("secret");
  await page.locator(id("password-prompt-connect")).click();
  const submit = page.locator(id("agent-setup-submit"));
  await expect(submit).toBeEnabled();
  await submit.click();
  await page.locator(id("agent-setup-progress")).waitFor();
  await page.evaluate(
    ([s, m]) =>
      window.__visual.emit("agent-setup-progress", {
        agentId: "agent-edge",
        sessionId: "visual-agent-setup",
        step: s,
        message: m,
      }),
    [step, message]
  );
  // The dialog steps aside: the setup tab under it is what this shows.
  await page.keyboard.press("Escape");
  await expect(page.locator("[role=dialog]")).toHaveCount(0);
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`agent setup tab at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("installed", async ({ page }) => {
        await boot(page, { populated: true, choiceHelp: true }, theme);
        await installAgent(page);
        const strip = page.locator(STRIP);
        await expect(strip).toHaveAttribute("data-variant", "agent-setup-installed");
        await expect(strip).toContainText("Agent installed");
        await expect(strip).toContainText("is ready to connect.");
        await expect(strip).not.toContainText("from the sidebar");
        const connect = page.locator(id("agent-setup-tab-connect-btn"));
        await expect(connect).toHaveText("Connect");
        await expect(connect).toHaveClass(/ui-btn--primary/);
        await expect(page.locator(id("agent-setup-tab-close-btn"))).toHaveClass(
          /ui-btn--secondary/
        );
        await expect(connect).toBeInViewport({ ratio: 1 });
        await restPointer(page);
        await CAPTURES.shoot(page, "installed", win, theme, STRIP);
      });

      test("failed", async ({ page }) => {
        await boot(page, { populated: true, choiceHelp: true }, theme);
        await installAgent(page, "failed", "The download of the agent failed: HTTP 404.");
        const strip = page.locator(STRIP);
        await expect(strip).toHaveAttribute("data-variant", "agent-setup-failed");
        await expect(strip).toContainText("Agent setup failed");
        const again = page.locator(id("agent-setup-tab-again-btn"));
        await expect(again).toHaveText("Set up again");
        await expect(again).toHaveClass(/ui-btn--primary/);
        await expect(page.locator(id("agent-setup-tab-close-btn"))).toHaveClass(
          /ui-btn--secondary/
        );
        await expect(again).toBeInViewport({ ratio: 1 });
        await restPointer(page);
        await CAPTURES.shoot(page, "failed", win, theme, STRIP);

        // It opens the agent's setup dialog; the tab and its output stay.
        await again.click();
        await page.locator(id("password-prompt-input")).fill("secret");
        await page.locator(id("password-prompt-connect")).click();
        await expect(page.locator(id("agent-setup-submit"))).toBeEnabled();
        await expect(strip).toBeAttached();
      });

      test("reconnecting", async ({ page }) => {
        await boot(page, { populated: true, choiceHelp: true }, theme);
        await installAgent(page);
        await page.evaluate(() =>
          window.__visual.emit("agent-state-change", {
            session_id: "agent-edge",
            state: "reconnecting",
          })
        );
        const strip = page.locator(STRIP);
        await expect(strip).toContainText("Reconnecting.");
        await expect(strip).not.toContainText("ready to connect");
        // #7546: no green check while the agent is not reachable, as its row says.
        const icon = strip.locator(".terminal-disconnect-overlay__icon");
        await expect(icon).toHaveAttribute("data-reachability", "connecting");
        await expect(icon).not.toHaveClass(/__icon--success/);
        await expect(page.locator(id("agent-setup-tab-connect-btn"))).toHaveCount(0);
        await expect(page.locator(id("agent-setup-tab-close-btn"))).toHaveClass(/ui-btn--primary/);
        await restPointer(page);
        await CAPTURES.shoot(page, "reconnecting", win, theme, STRIP);
      });
    });
  }
}
