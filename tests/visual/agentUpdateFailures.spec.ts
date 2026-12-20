/**
 * #7126: agent update failures and the waiting update in the rendered app.
 *
 * - The update strip's apply refused by the agent: a refused signature
 *   ("Couldn't verify the update", no Retry), a missing permission
 *   ("Couldn't update the agent on …" with the next step), a full disk (no
 *   Retry) and an unexplained failure (with Retry). Never "Couldn't complete
 *   that action". A refused older version is no failure (#8244): a neutral
 *   "No update needed on …" notice saying there is nothing to do.
 * - One event, one meaning (#8244): the strip and the toast draw the same
 *   meaning, the red failure octagon for a failure and the info glyph for a
 *   downgrade, never the warning triangle in one and the octagon in the other.
 * - After a refusal that applying again cannot get past, the strip shows the
 *   refused version and one next step that can work instead of the offer
 *   (#7882): "Set up agent…", or only Dismiss for a downgrade.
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
  diskFull: {
    code: "remote_error",
    message: "Remote agent error: Failed to apply update: No space left on device",
  },
  failed: {
    code: "remote_error",
    message: "Remote agent error: Failed to apply update: Connection reset by peer",
  },
} as const;

const STATES: Record<string, string> = {
  "strip-signature":
    "The agent refused the new version's signature: is it clearly a security stop, a failure in the strip and the toast alike?",
  "strip-downgrade":
    "The agent refused an older version: is it a calm notice (nothing failed), the same in the strip and the toast?",
  "strip-unauthorized":
    "termiHub was not allowed to update the agent: what next? Do the strip and the toast both say it failed?",
  "strip-diskFull": "The host's disk is full: does it say to free space, not to retry?",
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

/**
 * The toast, and the strip after it (#7882): `refused` names the strip's
 * refused-state action (`setup` or `dismiss`), `null` keeps the offer.
 * `meaning` is the one meaning both draw (#8244): the toast's type (`error`
 * for a failure, `info`) and, for a refused strip, its glyph.
 */
const STRIP_EXPECT = {
  signature: {
    title: "Couldn't verify the update",
    text: "signature check",
    retry: false,
    refused: "setup",
    meaning: "failure",
  },
  downgrade: {
    title: `No update needed on ${AGENT_NAME}`,
    text: "is newer than",
    retry: false,
    refused: "dismiss",
    meaning: "info",
  },
  unauthorized: {
    title: `Couldn't update the agent on ${AGENT_NAME}`,
    text: "Set the agent up again",
    retry: false,
    refused: "setup",
    meaning: "failure",
  },
  diskFull: {
    title: `Couldn't update the agent on ${AGENT_NAME}`,
    text: "Free some space on the host",
    retry: false,
    refused: null,
    meaning: "failure",
  },
  failed: {
    title: `Couldn't update the agent on ${AGENT_NAME}`,
    text: "Connection reset by peer",
    retry: true,
    refused: null,
    meaning: "failure",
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
    await expect(toast).not.toContainText(/reconnect/i);
    const strip = page.locator(id(`agent-update-banner-${AGENT}`));
    const apply = page.locator(id(`agent-update-banner-apply-${AGENT}`));
    const setup = page.locator(id(`agent-update-banner-setup-${AGENT}`));
    if (expected.refused === null) {
      await expect(apply).toBeVisible();
    } else {
      // The strip and the toast agree: no offer of the refused version.
      await expect(strip).toHaveAttribute("data-state", "refused");
      await expect(apply).toHaveCount(0);
      await expect(setup).toHaveCount(expected.refused === "setup" ? 1 : 0);
      // One event, one meaning (#8244): the strip's glyph is the toast's.
      await expect(strip).toHaveAttribute("data-meaning", expected.meaning);
      await expect(page.locator(id(`agent-update-banner-icon-${AGENT}`))).toHaveClass(
        expected.meaning === "failure" ? /lucide-octagon-x/ : /lucide-info/
      );
    }
    await expect(toast).toHaveAttribute(
      "data-type",
      expected.meaning === "failure" ? "error" : "info"
    );
    if (expected.meaning === "info") await expect(toast).not.toContainText("Couldn't");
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
  // The agent row's one mark says it (#8251).
  await expect(page.locator(id(`agent-state-${AGENT}`))).toHaveAttribute(
    "aria-label",
    /Update waits for 3 sessions to close/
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
  // The agent's log is one click away (#7882).
  await expect(page.locator(id(`update-agent-error-${AGENT}-diagnostics`))).toBeVisible();
  await expect(page.locator(id("update-agent-dialog"))).toBeVisible();
  await expect(page.getByText("Couldn't complete that action")).toHaveCount(0);
  await shot(page, "dialog-rolled-back");
});

test("dialog: not starting", async ({ page }) => {
  await confirmDialogUpdate(page, { kind: "deployed", success: false, installedVersion: null });
  const toast = page.locator(id(`update-agent-error-${AGENT}-notStarting`));
  await expect(toast).toContainText("The new version was installed but does not start.");
  await expect(toast).toContainText("~/.config/termihub-agent/logs");
  await expect(page.getByText("Couldn't complete that action")).toHaveCount(0);
  await shot(page, "dialog-not-starting");
});
