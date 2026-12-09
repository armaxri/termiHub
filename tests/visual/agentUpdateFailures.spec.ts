/**
 * #7126: agent update failures and the waiting update in the rendered app.
 *
 * - The update strip's apply refused by the agent: a refused signature
 *   ("Couldn't verify the update", no Retry), a refused older version and a
 *   missing permission (each "Couldn't update the agent on …" with the next
 *   step), and an unexplained failure (with Retry). Never "Couldn't complete
 *   that action".
 * - An update that waits for sessions to close: the strip becomes a one-line
 *   note with Cancel, and the row marker stays on.
 * - The Update agent dialog: a new version that did not start and was rolled
 *   back, and one that was installed but does not start.
 *
 * Each state is screenshotted at 800x600 in Dark and Light to
 * `screens/agent-update-failures/` (index.json lists the situations).
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "agent-update-failures");
const THEMES = ["dark", "light"] as const;
const AGENT = "agent-lab";
const AGENT_NAME = "Raspberry Pi in the lab behind the office firewall";
const id = (testId: string) => `[data-testid="${testId}"]`;

const SESSIONS = ["bash", "logs", "build"].map((title, i) => ({
  sessionId: `s${i + 1}`,
  title,
  type: "shell",
  status: "running",
  attached: false,
}));

const REFUSALS = {
  signature: {
    code: "update_signature_rejected",
    message: "Remote agent error: Update signature rejected: signature does not verify",
  },
  downgrade: {
    code: "update_downgrade_refused",
    message: "Remote agent error: Update refused by the downgrade policy: 0.4.0 < 0.5.0",
  },
  unauthorized: {
    code: "update_unauthorized",
    message: "Remote agent error: Update refused: missing or invalid update auth token",
  },
  failed: {
    code: "remote_error",
    message: "Remote agent error: Failed to apply update: No space left on device",
  },
} as const;

const STATES: Record<string, string> = {
  "strip-signature":
    "The agent refused the new version's signature: is it clearly a security stop?",
  "strip-downgrade": "The agent refused an older version: what happened and what next?",
  "strip-unauthorized": "termiHub was not allowed to update the agent: what next?",
  "strip-failed": "The update failed for another reason: is the reason readable, can I retry?",
  "strip-waiting": "The update waits for 3 sessions: is it still visible, can I cancel it?",
  "dialog-rolled-back": "The new version did not start and the old one runs again.",
  "dialog-not-starting": "The new version was installed but does not start.",
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, scenario: VisualScenario): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(() => {
    const store = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (store.sidebarView !== "connections") store.setSidebarView("connections");
  });
  await settle(page);
}

/** Offer a staged update on the agent, as `agent.update_available` does. */
async function stageUpdate(page: Page): Promise<void> {
  await page.evaluate((agent) => {
    const store = window.__visual.store.getState() as unknown as {
      setAgentUpdateAvailable(id: string, update: Record<string, unknown>): void;
    };
    store.setAgentUpdateAvailable(agent, {
      currentVersion: "0.5.0",
      availableVersion: "0.6.0",
      staged: true,
    });
  }, AGENT);
  await page.locator(id(`agent-update-banner-${AGENT}`)).waitFor();
}

async function shot(page: Page, state: string): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await page.screenshot({
      path: join(DIR, `${state}--800x600--${theme}.png`),
      animations: "disabled",
    });
  }
}

test.use({ viewport: { width: 800, height: 600 } });

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: THEMES.map((theme) => `${name}--800x600--${theme}.png`),
      })),
      null,
      2
    )}\n`
  );
});

const STRIP_EXPECT = {
  signature: { title: "Couldn't verify the update", text: "signature check", retry: false },
  downgrade: {
    title: `Couldn't update the agent on ${AGENT_NAME}`,
    text: "older version",
    retry: false,
  },
  unauthorized: {
    title: `Couldn't update the agent on ${AGENT_NAME}`,
    text: "isn't allowed",
    retry: false,
  },
  failed: {
    title: `Couldn't update the agent on ${AGENT_NAME}`,
    text: "No space left on device",
    retry: true,
  },
} as const;

for (const kind of Object.keys(REFUSALS) as (keyof typeof REFUSALS)[]) {
  test(`strip: ${kind}`, async ({ page }) => {
    await boot(page, {
      populated: true,
      rejects: { request_agent_deferred_update: REFUSALS[kind] },
    });
    await stageUpdate(page);
    await page.locator(id(`agent-update-banner-apply-${AGENT}`)).click();
    const toast = page.locator(id(`agent-update-error-${AGENT}-${kind}`));
    const expected = STRIP_EXPECT[kind];
    await expect(toast).toContainText(expected.title);
    await expect(toast).toContainText(expected.text);
    await expect(page.getByText("Couldn't complete that action")).toHaveCount(0);
    await expect(toast).not.toContainText("Remote agent error");
    await expect(page.locator(id(`agent-update-error-${AGENT}-retry`))).toHaveCount(
      expected.retry ? 1 : 0
    );
    await shot(page, `strip-${kind}`);
  });
}

test("strip: waiting", async ({ page }) => {
  await boot(page, {
    populated: true,
    agentSessions: { [AGENT]: SESSIONS },
    answers: { request_agent_deferred_update: { applied: false, activeSessions: 3 } },
  });
  await stageUpdate(page);
  await page.locator(id(`agent-update-banner-apply-${AGENT}`)).click();
  await page.locator(id(`agent-update-confirm-${AGENT}-confirm`)).click();
  const strip = page.locator(id(`agent-update-banner-${AGENT}`));
  await expect(strip).toHaveAttribute("data-state", "waiting");
  await expect(page.locator(id(`agent-update-banner-note-${AGENT}`))).toHaveText(
    "Updates to v0.6.0 when the last session closes."
  );
  await expect(page.locator(id(`agent-update-banner-cancel-${AGENT}`))).toBeVisible();
  await expect(page.locator(id(`agent-update-marker-${AGENT}`))).toHaveAttribute(
    "aria-label",
    "Update waits for 3 sessions to close"
  );
  await expect(strip).not.toContainText(/swap|disconnect/i);
  await shot(page, "strip-waiting");
});

async function confirmDialogUpdate(page: Page, result: unknown): Promise<void> {
  await boot(page, {
    populated: true,
    outdatedAgent: true,
    answers: { list_agent_hosts: [], update_agent: result },
  });
  await page
    .locator(id(`agent-header-${AGENT}`))
    .first()
    .click({ button: "right" });
  await page.locator(id("context-agent-update")).click();
  // The mock agent signs in with a password that is not saved.
  await page.locator(id("password-prompt-input")).fill("secret");
  await page.locator(id("password-prompt-connect")).click();
  await page.locator(id("update-agent-confirm")).click();
}

test("dialog: rolled back", async ({ page }) => {
  await confirmDialogUpdate(page, {
    kind: "rolledBack",
    reason: "the new agent binary failed to start",
    restoredVersion: "0.0.9",
    installedPath: ".local/bin/termihub-agent",
  });
  const toast = page.locator(id(`update-agent-error-${AGENT}-rolledBack`));
  await expect(toast).toContainText(`Couldn't update the agent on ${AGENT_NAME}`);
  await expect(toast).toContainText("The new version did not start; v0.0.9 is running again.");
  await expect(page.locator(id("update-agent-dialog"))).toBeVisible();
  await expect(page.getByText("Couldn't complete that action")).toHaveCount(0);
  await shot(page, "dialog-rolled-back");
});

test("dialog: not starting", async ({ page }) => {
  await confirmDialogUpdate(page, { kind: "deployed", success: false, installedVersion: null });
  const toast = page.locator(id(`update-agent-error-${AGENT}-notStarting`));
  await expect(toast).toContainText("The new version was installed but does not start.");
  await expect(page.getByText("Couldn't complete that action")).toHaveCount(0);
  await shot(page, "dialog-not-starting");
});
