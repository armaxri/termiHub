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
 * - A refused or failed apply never flashes the async button's green success
 *   look (#8258), on the apply button or the refused strip's buttons.
 * - One next step (#8259): the toast and the refused strip name the same
 *   next step, and the strip's button is that step ("Set up agent…").
 * - Said once (#9169): while the refused strip shows, no toast repeats it;
 *   the toast speaks only when the strip is off screen (another view shows).
 * - An update that waits for sessions to close: the strip becomes a one-line
 *   note with Cancel, and the row marker stays on.
 * - The Update agent dialog: a new version that did not start and was rolled
 *   back, and one that was installed but does not start. Updating again would
 *   end the same way, so the dialog closes and the toast offers "Set up
 *   agent…", the refused strip's own action (#8521), which opens the setup.
 * - One update glyph (#8521): the strip and the dialog's Update draw the same
 *   circled up arrow.
 * - An agent that needs an update before it works (#8268): its row's one
 *   action and its menu's first item are "Update agent…" with one glyph, a
 *   reason line names the fix, and the status bar counts the update.
 *
 * Each state is screenshotted at 800x600 in Dark and Light to
 * `screens/agent-update-failures/` (index.json lists the situations).
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { SCREENS } from "./surfaces";

// This spec shows a failure toast on purpose: its shots show the failure toast of each agent update failure (#10070).
test.use({ failureToastInShots: true });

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
    "The agent refused the new version's signature: is it clearly a security stop, with one next step (set the agent up again), said once in the strip and no toast beside it?",
  "strip-downgrade":
    "The agent refused an older version: is it a calm notice (nothing failed), said once in the strip?",
  "strip-unauthorized":
    "termiHub was not allowed to update the agent: what next? Does the strip say it failed, with no toast repeating it?",
  "toast-signature":
    "The signature was refused while another view showed: does the toast say it, with Set up agent… one click away?",
  "strip-diskFull": "The host's disk is full: does it say to free space, not to retry?",
  "strip-failed": "The update failed for another reason: is the reason readable, can I retry?",
  "strip-waiting": "The update waits for 3 sessions: is it still visible, can I cancel it?",
  "dialog-confirm":
    "Update a connected agent: does the dialog open with the same Installed and Available block as the update of an agent too old to connect?",
  "dialog-rolled-back":
    "The new version did not start and the old one runs again: is the next step (set the agent up again) one click away, with no Update that repeats it?",
  "dialog-not-starting":
    "The new version was installed but does not start: is the next step (set the agent up again) one click away, with no Update that repeats it?",
  "row-update-required":
    "The agent does not work with this termiHub until it is updated: is the update the obvious next step on the row, in its reason line and first in its menu?",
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

/**
 * Record every strip button that shows the async Button's success look
 * (`ui-btn--success`) from now on (#8258), read by {@link successFlashes}.
 */
async function watchSuccessFlash(page: Page): Promise<void> {
  await page.evaluate((agent) => {
    const seen: string[] = [];
    (window as unknown as { __successFlashes: string[] }).__successFlashes = seen;
    const record = () => {
      const strip = document.querySelector(`[data-testid="agent-update-banner-${agent}"]`);
      strip?.querySelectorAll(".ui-btn--success").forEach((b) => {
        seen.push(b.getAttribute("data-testid") ?? b.textContent ?? "?");
      });
    };
    new MutationObserver(record).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class"],
    });
  }, AGENT);
}

/** The strip buttons seen with the success look since {@link watchSuccessFlash}. */
async function successFlashes(page: Page): Promise<string[]> {
  // Past the Button's success window (1-3 s), so a late flash is seen too.
  await page.waitForTimeout(1500);
  return page.evaluate(
    () => (window as unknown as { __successFlashes: string[] }).__successFlashes
  );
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
    title: `Couldn't verify the update for “${AGENT_NAME}”`,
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
    title: `Couldn't update the agent on “${AGENT_NAME}”`,
    text: "Set the agent up again",
    retry: false,
    refused: "setup",
    meaning: "failure",
  },
  diskFull: {
    title: `Couldn't update the agent on “${AGENT_NAME}”`,
    text: "Free some space on the host",
    retry: false,
    refused: null,
    meaning: "failure",
  },
  failed: {
    title: `Couldn't update the agent on “${AGENT_NAME}”`,
    text: "Connection reset by peer",
    retry: true,
    refused: null,
    meaning: "failure",
  },
} as const;

/** Click the strip's Update, as the user does. */
async function applyFromStrip(page: Page): Promise<void> {
  await page.locator(id(`agent-update-banner-apply-${AGENT}`)).click();
}

for (const kind of Object.keys(REFUSALS) as (keyof typeof REFUSALS)[]) {
  test(`strip: ${kind}`, async ({ page }) => {
    await boot(page, {
      populated: true,
      rejects: { request_agent_deferred_update: REFUSALS[kind] },
    });
    await stageUpdate(page);
    await watchSuccessFlash(page);
    await applyFromStrip(page);
    const toast = page.locator(id(`agent-update-error-${AGENT}-${kind}`));
    const expected = STRIP_EXPECT[kind];
    const strip = page.locator(id(`agent-update-banner-${AGENT}`));
    const apply = page.locator(id(`agent-update-banner-apply-${AGENT}`));
    const setup = page.locator(id(`agent-update-banner-setup-${AGENT}`));
    await expect(page.getByText("Couldn't complete that action")).toHaveCount(0);
    if (expected.refused === null) {
      // The strip keeps its offer and does not say why: the toast does.
      await expect(toast).toContainText(expected.title);
      await expect(toast).toContainText(expected.text);
      await expect(toast).not.toContainText("Remote agent error");
      await expect(page.locator(id(`agent-update-error-${AGENT}-retry`))).toHaveCount(
        expected.retry ? 1 : 0
      );
      await expect(toast).not.toContainText(/reconnect/i);
      await expect(toast).toHaveAttribute("data-type", "error");
      await expect(apply).toBeVisible();
    } else {
      await expect(strip).toHaveAttribute("data-state", "refused");
      await expect(apply).toHaveCount(0);
      await expect(setup).toHaveCount(expected.refused === "setup" ? 1 : 0);
      // Said once (#9169): the strip on screen says it, so no toast repeats it.
      await page.waitForTimeout(300);
      await expect(toast).toHaveCount(0);
      await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
      const note = page.locator(id(`agent-update-banner-note-${AGENT}`));
      await expect(note).not.toContainText(/remote agent error|reconnect|don't retry/i);
      // #9169: the note names no action the strip has no button for.
      await expect(note).not.toContainText(/\breport\b/i);
      // One event, one meaning (#8244): the strip draws the kind's glyph.
      await expect(strip).toHaveAttribute("data-meaning", expected.meaning);
      await expect(page.locator(id(`agent-update-banner-icon-${AGENT}`))).toHaveClass(
        expected.meaning === "failure" ? /lucide-octagon-x/ : /lucide-info/
      );
    }
    // No green success flash at any point since the click, on any strip button (#8258).
    expect(await successFlashes(page)).toEqual([]);
    await shot(page, `strip-${kind}`);
  });
}

/** The refused kinds: their strip carries the outcome (#7882). */
const REFUSED_KINDS = (Object.keys(STRIP_EXPECT) as (keyof typeof STRIP_EXPECT)[]).filter(
  (kind) => STRIP_EXPECT[kind].refused !== null
);

for (const kind of REFUSED_KINDS) {
  // #9169: the refusal lands while another view shows, so the strip is off
  // screen and the toast says it, naming the strip's one next step (#8259).
  test(`toast: ${kind} while the strip is off screen`, async ({ page }) => {
    await boot(page, { populated: true });
    await stageUpdate(page);
    // Hold the apply call, so the refusal arrives after the view changed.
    await page.evaluate(() => {
      const w = window as unknown as {
        __VISUAL_SCENARIO__: { answers?: Record<string, unknown> };
        __refuseUpdate?: (err: unknown) => void;
      };
      const held = new Promise((_, reject) => {
        w.__refuseUpdate = reject;
      });
      w.__VISUAL_SCENARIO__.answers = {
        ...w.__VISUAL_SCENARIO__.answers,
        request_agent_deferred_update: held,
      };
    });
    await applyFromStrip(page);
    await page.evaluate(() => {
      const store = window.__visual.store.getState() as unknown as {
        setSidebarView(view: string): void;
      };
      store.setSidebarView("services");
    });
    await expect(page.locator(id(`agent-update-banner-${AGENT}`))).toHaveCount(0);
    await page.evaluate(
      (err) => (window as unknown as { __refuseUpdate: (e: unknown) => void }).__refuseUpdate(err),
      REFUSALS[kind]
    );
    const expected = STRIP_EXPECT[kind];
    const toast = page.locator(id(`agent-update-error-${AGENT}-${kind}`));
    await expect(toast).toContainText(expected.title);
    await expect(toast).toContainText(expected.text);
    await expect(toast).not.toContainText("Remote agent error");
    await expect(toast).not.toContainText(/reconnect|don't retry|\breport\b/i);
    await expect(toast).toHaveAttribute(
      "data-type",
      expected.meaning === "failure" ? "error" : "info"
    );
    if (expected.meaning === "info") await expect(toast).not.toContainText("Couldn't");
    await expect(page.locator(id(`agent-update-error-${AGENT}-retry`))).toHaveCount(0);
    await expect(page.locator(id(`agent-update-error-${AGENT}-setup`))).toHaveCount(
      expected.refused === "setup" ? 1 : 0
    );
    if (kind === "signature") await shot(page, "toast-signature");
    // One next step (#8259): back in Connections, the strip's note ends with
    // the toast's next step.
    await page.evaluate(() => {
      const store = window.__visual.store.getState() as unknown as {
        setSidebarView(view: string): void;
      };
      store.setSidebarView("connections");
    });
    const note = await page.locator(id(`agent-update-banner-note-${AGENT}`)).innerText();
    const nextStep = expected.refused === "setup" ? note : note.split(". ").pop()!;
    await expect(toast).toContainText(nextStep);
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

/** Open the Update agent confirm on the outdated agent and sign in. */
async function openConfirmDialog(page: Page, result: unknown): Promise<void> {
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
  await page.locator(id("update-agent-confirm")).waitFor();
}

async function confirmDialogUpdate(page: Page, result: unknown): Promise<void> {
  await openConfirmDialog(page, result);
  const confirm = page.locator(id("update-agent-confirm"));
  // One update glyph (#8521): the dialog's Update draws the strip's circled arrow.
  await expect(confirm.locator("svg")).toHaveClass(/lucide-circle-arrow-up/);
  await confirm.click();
}

/**
 * After an update that updating again would repeat (#8521): the dialog is
 * gone, so no Update repeats it, and the toast's "Set up agent…" opens setup.
 */
async function expectSetupOffered(page: Page, toastTestId: string): Promise<void> {
  await expect(page.locator(id("update-agent-dialog"))).toHaveCount(0);
  const toast = page.locator(id(toastTestId));
  await expect(toast).toContainText(/set the agent up again/i);
  await expect(page.locator(id(`update-agent-error-${AGENT}-retry`))).toHaveCount(0);
  await expect(page.locator(id(`update-agent-error-${AGENT}-setup`))).toHaveText("Set up agent…");
}

test("dialog: confirm", async ({ page }) => {
  await openConfirmDialog(page, { kind: "deployed", success: true, installedVersion: null });
  // #9962: the shared Installed → Available block, as the setup dialog's
  // update mode opens with.
  const versions = page.locator(id("update-agent-versions"));
  await expect(versions).toHaveClass(/agent-version-change/);
  await expect(versions).toContainText("Installed");
  await expect(versions).toContainText("Available");
  await expect(page.locator(id("update-agent-confirm"))).toBeInViewport({ ratio: 1 });
  await shot(page, "dialog-confirm");
});

test("dialog: rolled back", async ({ page }) => {
  await confirmDialogUpdate(page, {
    kind: "rolledBack",
    reason: "the new agent binary failed to start",
    restoredVersion: "0.0.9",
    installedPath: ".local/bin/termihub-agent",
  });
  const toast = page.locator(id(`update-agent-error-${AGENT}-rolledBack`));
  await expect(toast).toContainText(`Couldn't update the agent on “${AGENT_NAME}”`);
  await expect(toast).toContainText("The new version did not start; v0.0.9 is running again.");
  await expectSetupOffered(page, `update-agent-error-${AGENT}-rolledBack`);
  // The agent's log is one click away too (#7882).
  await expect(page.locator(id(`update-agent-error-${AGENT}-diagnostics`))).toBeVisible();
  await expect(page.getByText("Couldn't complete that action")).toHaveCount(0);
  await shot(page, "dialog-rolled-back");
  // The toast's Set up agent… opens the setup, as the refused strip's does.
  await page.locator(id(`update-agent-error-${AGENT}-setup`)).click();
  // (It asks for the unsaved SSH password on top of it.)
  await expect(page.getByRole("dialog", { name: `Set up agent: ${AGENT_NAME}` })).toHaveCount(1);
});

test("dialog: not starting", async ({ page }) => {
  await confirmDialogUpdate(page, { kind: "deployed", success: false, installedVersion: null });
  const toast = page.locator(id(`update-agent-error-${AGENT}-notStarting`));
  await expect(toast).toContainText("The new version was installed but does not start.");
  await expect(toast).toContainText("~/.config/termihub-agent/logs");
  await expectSetupOffered(page, `update-agent-error-${AGENT}-notStarting`);
  await expect(page.getByText("Couldn't complete that action")).toHaveCount(0);
  await shot(page, "dialog-not-starting");
});

test("row: update required", async ({ page }) => {
  await boot(page, {
    populated: true,
    // A major version ahead of the desktop's 0.1.0: it does not work until updated.
    labAgent: {
      capabilities: { connectionTypes: [], maxSessions: 4, agentVersion: "9.0.0" },
      // Expanded with no saved connections: its empty list must not offer New connection.
      isExpanded: true,
    },
  });
  const header = page.locator(id(`agent-header-${AGENT}`)).first();
  await expect(page.locator(id(`agent-state-${AGENT}`))).toHaveAttribute("data-mark", "required");
  await expect(page.locator(id(`agent-state-${AGENT}`))).toHaveAttribute(
    "aria-label",
    /Update the agent to use it/
  );
  // The reason line names the fix, as a failed connect's does.
  const reason = page.locator(id(`agent-reason-${AGENT}`));
  await expect(reason).toContainText("does not work with this termiHub");
  await expect(page.locator(id(`agent-reason-step-update-${AGENT}`))).toHaveText("Update agent");
  // Its empty list says what its menu says: no New connection until the update (#8273).
  await expect(page.locator(id(`agent-empty-${AGENT}`))).toHaveText(
    "No connections yet. Update the agent first."
  );
  await expect(page.locator(id(`agent-empty-new-connection-${AGENT}`))).toHaveCount(0);
  // The row's one action is the update, never New connection.
  await header.hover();
  const action = page.locator(id(`agent-update-required-${AGENT}`));
  await expect(action).toHaveAttribute("aria-label", "Update agent…");
  await expect(page.locator(id(`agent-new-connection-${AGENT}`))).toHaveCount(0);
  const actionGlyph = await action.locator("svg").getAttribute("class");
  // The status bar counts the required update.
  await expect(page.locator(id("agent-updates-indicator"))).toHaveAttribute(
    "aria-label",
    /1 update required/
  );
  // The menu lists it first, named and drawn as the row's action.
  await header.click({ button: "right" });
  const first = page.getByRole("menuitem").first();
  await expect(first).toHaveAttribute("data-testid", "context-agent-update");
  await expect(first).toHaveText("Update agent…");
  expect(await first.locator("svg").getAttribute("class")).toBe(actionGlyph);
  await expect(page.locator(id("context-agent-new-shell"))).toContainText("Update the agent first");
  // The waiting items keep their glyph in the icon column, as New folder does, and their
  // reason line under their label (#8273).
  const glyphX = async (testId: string) =>
    (await page.locator(`${id(testId)} > svg`).boundingBox())?.x;
  const folderGlyphX = await glyphX("context-agent-new-folder");
  expect(folderGlyphX).toBeDefined();
  for (const waiting of ["context-agent-new-shell", "context-agent-new-connection"]) {
    expect(await glyphX(waiting)).toBe(folderGlyphX);
    const item = page.locator(id(waiting));
    const title = await item.locator(".ui-menu__title").boundingBox();
    const description = await item.locator(".ui-menu__description").boundingBox();
    expect(description?.x).toBe(title?.x);
    expect(title!.x).toBeGreaterThan(folderGlyphX!);
  }
  await shot(page, "row-update-required");
});
