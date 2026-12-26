/**
 * #7249: the agent setup tab once the setup installed the agent. Its strip
 * offers Connect as the primary action, with Close tab beside it, instead of
 * saying to connect "from the sidebar". #7326: a setup that failed offers Set up
 * again before Close tab, and an installed agent that is already reconnecting
 * says so instead of "ready to connect", in amber rather than green (#7546).
 * #7881: a failed download says the setup dialog's plain title and next step,
 * the raw text behind Details, and Set up again leads with the local file.
 * #8282: the setup tab's mark draws what its notice draws: the failure octagon
 * for a failed setup, the stop glyph for a cancelled one, as soon as the strip
 * says it, while the shell is still open (#8285) and once it ended.
 * #8520: once the setup has its outcome, no loading toast spins beside it.
 * #9168: with the setup tab closed, the agent's row still says the setup
 * failed and why, with Set up again leading and Show error, and the status-bar
 * chip counts it as failed.
 * #9169: a failure its strip shows is said once: no toast repeats it. With the
 * setup tab behind another tab and Connections not showing, the toast says it.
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
  "failed-row":
    "The setup failed and its tab is closed: does the agent's row still say so, with Set up again?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("agent-setup-tab", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

/** Open the edge agent's setup dialog and start the setup, up to its progress block. */
async function startSetup(page: Page): Promise<void> {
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
}

/** Let the edge agent's setup report `step`, as the backend's progress event does. */
async function emitSetupStep(
  page: Page,
  step: string,
  message: string,
  failureKind?: string
): Promise<void> {
  await page.evaluate(
    ([s, m, k]) =>
      window.__visual.emit("agent-setup-progress", {
        agentId: "agent-edge",
        sessionId: "visual-agent-setup",
        step: s,
        message: m,
        ...(k ? { failureKind: k } : {}),
      }),
    [step, message, failureKind] as const
  );
}

/** The failure toast of the edge agent's setup (#9169: only when its strip is off screen). */
function setupFailureToast(page: Page) {
  return page.locator("[data-sonner-toast]", { hasText: "Couldn't set up the agent" });
}

/** Set up the edge agent and let its setup report `step` (installed, a failure, a cancel). */
async function installAgent(
  page: Page,
  step: "installed" | "failed" | "cancelled" = "installed",
  message = "Agent installed",
  failureKind?: string
): Promise<void> {
  await startSetup(page);
  await emitSetupStep(page, step, message, failureKind);
  // The dialog steps aside: the setup tab under it is what this shows.
  await page.keyboard.press("Escape");
  await expect(page.locator("[role=dialog]")).toHaveCount(0);
  // #8520: the setup has its outcome, so no "Setting up the agent…" toast spins beside it.
  await expect(
    page.locator("[data-sonner-toast]", { hasText: "Setting up the agent" })
  ).toHaveCount(0);
}

/** The lucide glyph (`lucide-octagon-x`) the first svg under `selector` draws. */
async function glyphOf(page: Page, selector: string): Promise<string | undefined> {
  const classes = (await page.locator(`${selector} svg`).first().getAttribute("class")) ?? "";
  return classes.split(/\s+/).find((c) => c.startsWith("lucide-"));
}

/** The active setup tab's id, read from its tab's test id. */
async function activeTabId(page: Page): Promise<string> {
  const testId = await page
    .locator("[role=tab][aria-selected=true]")
    .first()
    .getAttribute("data-testid");
  const tabId = testId?.replace(/^tab-/, "") ?? "";
  expect(tabId, "the setup tab is active").not.toBe("");
  return tabId;
}

/** End the setup tab's shell, as the script's exit does. */
async function endShell(page: Page, tabId: string): Promise<void> {
  await page.evaluate(
    (t) =>
      window.__visual.setSessions({
        [t]: {
          status: "disconnected",
          reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
          endReason: "unexpected",
          exit: { reason: "clean", code: 1 },
        },
      }),
    tabId
  );
}

/**
 * #8282: the setup tab's mark is `status` and draws the glyph its setup
 * notice draws, never the green connected dot or the ended mark.
 */
async function expectSetupTabMarkMatchesNotice(
  page: Page,
  tabId: string,
  status: string
): Promise<void> {
  const dot = id(`tab-state-dot-${tabId}`);
  await expect(page.locator(dot)).toHaveClass(new RegExp(`\\btab__state-dot--${status}\\b`));
  await expect(page.locator(dot)).not.toHaveClass(/tab__state-dot--(connected|disconnected)\b/);
  const notice = await glyphOf(page, `${STRIP} .ui-pane-notice__icon`);
  expect(notice, "the notice draws an icon").toBeTruthy();
  expect(await glyphOf(page, dot), "tab mark == notice icon").toBe(notice);
}

/**
 * #8285: a failed or cancelled setup's mark follows its outcome while the
 * shell is still open (a download or upload failure and a cancel leave it
 * running), and still once the shell ended (#8282).
 */
async function expectSetupTabMarkOpenThenEnded(page: Page, status: string): Promise<void> {
  const tabId = await activeTabId(page);
  await expectSetupTabMarkMatchesNotice(page, tabId, status);
  await endShell(page, tabId);
  await expectSetupTabMarkMatchesNotice(page, tabId, status);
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
        // #9057: Close tab is the strip's one close control.
        await expect(strip.locator(".ui-pane-notice__dismiss")).toHaveCount(0);
        await restPointer(page);
        await CAPTURES.shoot(page, "installed", win, theme, STRIP);
      });

      test("failed", async ({ page }) => {
        await boot(page, { populated: true, choiceHelp: true }, theme);
        await installAgent(
          page,
          "failed",
          "Failed to obtain agent binary: Download failed: HTTP 404 Not Found for https://github.com/armaxri/termiHub/releases/download/dev-develop-latest/termihub-agent-linux-x64",
          "notPublished"
        );
        const strip = page.locator(STRIP);
        await expect(strip).toHaveAttribute("data-variant", "agent-setup-failed");
        // #8214: a failed setup draws the shared failure glyph, not the warning triangle.
        const glyph = strip.locator(".ui-pane-notice__icon svg");
        await expect(glyph).toHaveClass(/lucide-octagon-x/);
        await expect(glyph).not.toHaveClass(/lucide-triangle-alert/);
        // #7881: the dialog's plain words, not the raw HTTP line.
        await expect(strip).toContainText("No agent build is published for this version");
        await expect(strip).toContainText("Use a local file");
        await expect(strip).not.toContainText("internet");
        await expect(page.locator(id("agent-setup-tab-reason-details"))).not.toHaveAttribute(
          "open"
        );
        const again = page.locator(id("agent-setup-tab-again-btn"));
        await expect(again).toHaveText("Set up again");
        await expect(again).toHaveClass(/ui-btn--primary/);
        await expect(page.locator(id("agent-setup-tab-close-btn"))).toHaveClass(
          /ui-btn--secondary/
        );
        await expect(again).toBeInViewport({ ratio: 1 });
        // #9169: the strip on screen says the failure, so no toast repeats it.
        await expect(setupFailureToast(page)).toHaveCount(0);
        await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
        // #8285: the shell is still open, and the tab already draws the octagon.
        await expectSetupTabMarkMatchesNotice(page, await activeTabId(page), "failed");
        await restPointer(page);
        await CAPTURES.shoot(page, "failed", win, theme, STRIP);

        // It opens the agent's setup dialog on the local file, not on the
        // download that just failed (#7881); the tab and its output stay.
        await again.click();
        await page.locator(id("password-prompt-input")).fill("secret");
        await page.locator(id("password-prompt-connect")).click();
        await expect(page.locator(id("agent-setup-last-download-failed"))).toBeVisible();
        await expect(page.locator(id("agent-setup-binary-path"))).toBeVisible();
        await expect(strip).toBeAttached();
      });

      // #9169: the setup fails while neither its tab nor its row shows, so
      // the toast says it, with the dialog's plain words.
      test("failed off screen", async ({ page }) => {
        await boot(page, { populated: true, choiceHelp: true }, theme);
        await startSetup(page);
        // The dialog closes with the setup running: a loading toast takes over.
        await page.keyboard.press("Escape");
        await expect(
          page.locator("[data-sonner-toast]", { hasText: "Setting up the agent" })
        ).toHaveCount(1);
        await page.evaluate(() => {
          const s = window.__visual.store.getState() as unknown as {
            setSidebarView(view: string): void;
            addTab(...args: unknown[]): string;
          };
          s.setSidebarView("services");
          s.addTab("shell", "local", { type: "local", config: {} }, { contentType: "terminal" });
        });
        await expect(page.locator(STRIP)).toHaveCount(0);
        await emitSetupStep(
          page,
          "failed",
          "Failed to obtain agent binary: Download failed: HTTP 404 Not Found",
          "notPublished"
        );
        const toast = setupFailureToast(page);
        await expect(toast).toHaveCount(1);
        await expect(toast).toContainText("No agent build is published for this version");
        await expect(
          page.locator("[data-sonner-toast]", { hasText: "Setting up the agent" })
        ).toHaveCount(0);
      });

      test("failed row", async ({ page }) => {
        await boot(page, { populated: true, choiceHelp: true }, theme);
        await installAgent(
          page,
          "failed",
          "Failed to obtain agent binary: Download failed: HTTP 404 Not Found",
          "notPublished"
        );
        await page.locator(id("agent-setup-tab-close-btn")).click();
        await expect(page.locator(STRIP)).toHaveCount(0);
        const row = page.locator(id("agent-node-agent-edge"));
        const reason = page.locator(id("agent-reason-agent-edge"));
        await expect(reason).toContainText(
          "Setup failed: No agent build is published for this version."
        );
        await expect(reason).toHaveAttribute("data-state", "error");
        const again = page.locator(id("agent-reason-step-setup-agent-edge"));
        await expect(again).toHaveText("Set up again");
        await expect(page.locator(id("agent-reason-step-details-agent-edge"))).toHaveText(
          "Show error"
        );
        await expect(page.locator(id("agent-reason-step-reconnect-agent-edge"))).toHaveCount(0);
        await expect(row.locator(id("agent-state-agent-edge"))).toHaveAttribute(
          "aria-label",
          /Setup failed/
        );
        // The status-bar chip counts it as failed, as its row says, beside the
        // scenario's unreachable build server.
        await expect(page.locator(id("agent-updates-indicator"))).toHaveAttribute(
          "aria-label",
          /\b2 failed\b/
        );
        await restPointer(page);
        await CAPTURES.shoot(page, "failed-row", win, theme, id("sidebar"));

        // Set up again opens the setup again, on the local file (#7881).
        await again.click();
        await page.locator(id("password-prompt-input")).fill("secret");
        await page.locator(id("password-prompt-connect")).click();
        await expect(page.locator(id("agent-setup-last-download-failed"))).toBeVisible();
      });

      test("failed tab mark", async ({ page }) => {
        await boot(page, { populated: true, choiceHelp: true }, theme);
        await installAgent(page, "failed", "Upload failed: Permission denied");
        await expect(page.locator(STRIP)).toHaveAttribute("data-variant", "agent-setup-failed");
        await expectSetupTabMarkOpenThenEnded(page, "failed");
        expect(await glyphOf(page, `${STRIP} .ui-pane-notice__icon`)).toBe("lucide-octagon-x");
      });

      test("cancelled tab mark", async ({ page }) => {
        await boot(page, { populated: true, choiceHelp: true }, theme);
        await installAgent(page, "cancelled", "Setup cancelled");
        await expect(page.locator(STRIP)).toHaveAttribute("data-variant", "agent-setup-cancelled");
        await expectSetupTabMarkOpenThenEnded(page, "cancelled");
        expect(await glyphOf(page, `${STRIP} .ui-pane-notice__icon`)).toBe("lucide-stop");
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
        // The tone is on the pane notice's icon slot (#8040), the reachability on the glyph.
        const slot = strip.locator(".ui-pane-notice__icon");
        await expect(slot.locator("svg")).toHaveAttribute("data-reachability", "connecting");
        await expect(slot).not.toHaveClass(/__icon--success/);
        await expect(slot).toHaveClass(/__icon--warning/);
        await expect(page.locator(id("agent-setup-tab-connect-btn"))).toHaveCount(0);
        // #9057: nothing left to decide, so Close tab is secondary, and the
        // strip has no dismiss "x" under the tab's own.
        await expect(page.locator(id("agent-setup-tab-close-btn"))).toHaveClass(
          /ui-btn--secondary/
        );
        await expect(strip.locator(".ui-pane-notice__dismiss")).toHaveCount(0);
        await restPointer(page);
        await CAPTURES.shoot(page, "reconnecting", win, theme, STRIP);
      });
    });
  }
}
