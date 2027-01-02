/**
 * #7124: background sessions on an agent can be stopped from where they are
 * listed, and Delete agent says what stays on the host. Captures the "Active
 * sessions" row menu, "Running sessions…" with Stop and Stop all…, the Stop
 * all confirm, and the Delete confirm with its counts. 1280x800, dark and
 * light. #10132: Delete agent offers Undo like every saved item, and its
 * confirm says the agent's saved connections stay on its host; those captures
 * (the plain confirm, the Stop and delete confirm, the Undo toast) are
 * 800x600. #10134: the plain confirm at 1280x800 too, and the confirm for a
 * disconnected agent, which cannot be asked what runs or is saved on its host,
 * at both sizes. Screenshots land in screens/agent-stop-sessions/ for review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";
import { parkPointer } from "./parkPointer";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "agent-stop-sessions");
const AGENT = "agent-lab";
const id = (testId: string) => `[data-testid="${testId}"]`;

const ACTIVE = [
  { sessionId: "s-build", title: "nightly build · Bash", type: "shell", status: "running" },
  { sessionId: "s-logs", title: "tail logs · Bash", type: "shell", status: "running" },
].map((s) => ({ ...s, attached: false }));

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const HOST_SESSIONS = {
  supported: true,
  sessions: [
    ["s-build", "nightly build · Bash", "self", 42],
    ["s-logs", "tail logs · Bash", "none", 180],
    ["s-deploy", "deploy watcher · Bash", "other", 15],
  ].map(([sessionId, title, holder, age]) => ({
    sessionId,
    title,
    type: "shell",
    status: "running",
    createdAt: minutesAgo(age as number),
    lastActivity: minutesAgo(1),
    holder,
    definitionId: null,
  })),
};

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Connections saved on the agent (#10132): they stay on its host. */
const SAVED = ["Lab shell", "Serial console", "Docker build", "Log tail"].map((name, i) => ({
  id: `agent-def-${i}`,
  name,
  sessionType: "shell",
  config: {},
  persistent: false,
  folderId: null,
}));

interface BootOptions {
  /** Background sessions run on the agent (default true). */
  running?: boolean;
  /** Seed the agent's saved connections (#10132). */
  saved?: boolean;
}

async function boot(page: Page, theme: string, opts: BootOptions = {}): Promise<void> {
  const running = opts.running ?? true;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(
    ({ agent, active, host, saved }) => {
      window.__VISUAL_SCENARIO__ = {
        populated: true,
        agentSessions: { [agent]: active },
        agentSessionsExpanded: true,
        answers: { list_agent_host_sessions: host },
        ...(saved ? { agentDefinitions: { [agent]: saved } } : {}),
      };
    },
    {
      agent: AGENT,
      active: running ? ACTIVE : [],
      host: HOST_SESSIONS,
      saved: opts.saved ? SAVED : null,
    }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(
    ({ t, agent, running }) => {
      const api = window.__visual.store as unknown as {
        getState(): { sidebarView: string; setSidebarView(view: string): void };
        setState(partial: unknown): void;
      };
      if (api.getState().sidebarView !== "connections")
        api.getState().setSidebarView("connections");
      // Two background sessions this computer tracks run on the agent.
      const session = (def: string) => ({
        connectionId: `${agent}:${def}`,
        sessionId: `s-${def}`,
        state: "running",
        attachedTabIds: [],
      });
      if (running) {
        api.setState({
          persistentSessions: {
            [`${agent}:build`]: session("build"),
            [`${agent}:logs`]: session("logs"),
          },
        });
      }
      window.__visual.applyTheme(t);
    },
    { t: theme, agent: AGENT, running }
  );
  if (running) await page.locator(id("agent-session-s-build")).waitFor();
  else await page.locator(id(`agent-header-${AGENT}`)).waitFor();
  await settle(page);
}

for (const theme of ["dark", "light"]) {
  test(`Active sessions row menu (${theme}, #7124)`, async ({ page }) => {
    await boot(page, theme);
    await page.locator(id("agent-session-s-build")).click({ button: "right" });
    await expect(page.locator(id("context-agent-session-open-s-build"))).toHaveText(
      "Open in a tab"
    );
    await expect(page.locator(id("context-agent-session-stop-s-build"))).toHaveText(
      "Stop session…"
    );
    await settle(page);
    await page.screenshot({ path: join(DIR, `row-menu-${theme}.png`) });

    await page.locator(id("context-agent-session-stop-s-build")).click();
    const dialog = page.locator(id("confirm-stop-session-dialog"));
    await expect(dialog).toContainText("Stop “nightly build · Bash”?");
    await settle(page);
    await page.screenshot({ path: join(DIR, `row-stop-confirm-${theme}.png`) });
  });

  test(`Running sessions with Stop and Stop all (${theme}, #7124, #9172)`, async ({ page }) => {
    await boot(page, theme);
    await page.locator(id(`agent-more-${AGENT}`)).focus();
    await page.keyboard.press("Enter");
    await page.locator(id(`agent-running-sessions-${AGENT}`)).click();
    const dialog = page.locator(id("running-sessions-dialog"));
    await expect(dialog).toBeVisible();
    // The sidebar rows' verbs and marks (#9172).
    for (const sid of ["s-build", "s-logs", "s-deploy"]) {
      await expect(page.locator(id(`running-session-stop-${sid}`))).toHaveText("Stop session…");
    }
    await expect(page.locator(id("running-session-open-s-build"))).toHaveText("Show tab");
    await expect(page.locator(id("running-session-open-s-logs"))).toHaveText("Open in a tab");
    await expect(page.locator(id("running-session-takeover-s-deploy"))).toHaveText("Take over…");
    await expect(page.locator(id("running-session-holder-s-build"))).toHaveAttribute(
      "aria-label",
      "Open in this termiHub"
    );
    await expect(page.locator(id("running-sessions-stop-all"))).toHaveText("Stop all…");
    await settle(page);
    await page.screenshot({ path: join(DIR, `running-sessions-${theme}.png`) });

    await page.locator(id("running-sessions-stop-all")).click();
    const confirm = page.locator(id("running-sessions-stop-all-dialog"));
    await expect(confirm).toContainText("3 sessions running on");
    await expect(confirm).toContainText("1 of them is used by another termiHub");
    await settle(page);
    await page.screenshot({ path: join(DIR, `stop-all-confirm-${theme}.png`) });
  });

  test(`Delete agent says what stays on the host (${theme}, #7124)`, async ({ page }) => {
    await boot(page, theme);
    await page.locator(id(`agent-header-${AGENT}`)).click({ button: "right" });
    await page.locator(id("context-agent-delete")).click();
    const dialog = page.locator(id("confirm-delete-dialog"));
    await expect(dialog).toContainText("2 background sessions keep running on");
    await expect(dialog).toContainText("The agent stays installed there.");
    await expect(page.locator(id("confirm-delete-confirm"))).toHaveText("Stop and delete");
    await expect(page.locator(id("confirm-delete-alternate"))).toHaveText("Delete");
    await settle(page);
    await page.screenshot({ path: join(DIR, `delete-confirm-${theme}.png`) });
  });
}

// #10132: Delete agent goes through the one delete flow, with Undo, and its
// confirm says the agent's saved connections stay on its host.
test.describe("Delete agent with Undo (#10132)", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  for (const theme of ["dark", "light"]) {
    test(`plain confirm when nothing runs (${theme})`, async ({ page }) => {
      await boot(page, theme, { running: false, saved: true });
      await page.locator(id(`agent-header-${AGENT}`)).click({ button: "right" });
      await page.locator(id("context-agent-delete")).click();
      const dialog = page.locator(id("confirm-delete-dialog"));
      await expect(dialog).toContainText("Delete agent");
      await expect(dialog).toContainText("Its 4 saved connections stay on");
      await expect(dialog).toContainText("You can undo it right after.");
      await expect(dialog).not.toContainText("cannot be undone");
      await expect(page.locator(id("confirm-delete-confirm"))).toHaveText("Delete");
      await parkPointer(page);
      await settle(page);
      await page.screenshot({ path: join(DIR, `delete-plain-confirm-800-${theme}.png`) });

      await page.locator(id("confirm-delete-confirm")).click();
      await expect(page.locator(id(`agent-header-${AGENT}`))).toHaveCount(0);
      const toast = page.locator(id("agent-delete-undo-toast"));
      await expect(toast).toContainText("Deleted agent");
      await parkPointer(page);
      await settle(page);
      await page.screenshot({ path: join(DIR, `delete-undo-toast-800-${theme}.png`) });

      await page.locator(id("agent-delete-undo-toast-undo")).click();
      await expect(page.locator(id(`agent-header-${AGENT}`))).toBeVisible();
      await expect(page.locator(id("agent-definition-agent-def-0"))).toBeVisible();
    });

    test(`Stop and delete confirm names the saved connections (${theme})`, async ({ page }) => {
      await boot(page, theme, { saved: true });
      await page.locator(id(`agent-header-${AGENT}`)).click({ button: "right" });
      await page.locator(id("context-agent-delete")).click();
      const dialog = page.locator(id("confirm-delete-dialog"));
      await expect(dialog).toContainText("2 background sessions keep running on");
      await expect(dialog).toContainText("Its 4 saved connections stay on");
      await expect(dialog).not.toContainText("cannot be undone");
      await expect(page.locator(id("confirm-delete-confirm"))).toHaveText("Stop and delete");
      await parkPointer(page);
      await settle(page);
      await page.screenshot({ path: join(DIR, `delete-stop-confirm-800-${theme}.png`) });
    });
  }
});

// #10134: the plain confirm at the larger size, and a disconnected agent's
// confirm, which cannot count what runs or is saved on its host, at both.
for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(`Delete agent confirms at ${size} (#10134)`, () => {
    test.use({ viewport });

    for (const theme of ["dark", "light"]) {
      if (viewport.width > 800) {
        test(`plain confirm when nothing runs (${theme})`, async ({ page }) => {
          await boot(page, theme, { running: false, saved: true });
          await page.locator(id(`agent-header-${AGENT}`)).click({ button: "right" });
          await page.locator(id("context-agent-delete")).click();
          const dialog = page.locator(id("confirm-delete-dialog"));
          await expect(dialog).toContainText("Its 4 saved connections stay on");
          await expect(page.locator(id("confirm-delete-confirm"))).toHaveText("Delete");
          await parkPointer(page);
          await settle(page);
          await page.screenshot({ path: join(DIR, `delete-plain-confirm-${size}-${theme}.png`) });
        });
      }

      test(`disconnected agent's confirm (${theme})`, async ({ page }) => {
        await boot(page, theme, { running: false });
        const edge = "agent-edge";
        await page.locator(id(`agent-header-${edge}`)).click({ button: "right" });
        await page.locator(id("context-agent-delete")).click();
        const dialog = page.locator(id("confirm-delete-dialog"));
        await expect(dialog).toContainText("Delete agent");
        await expect(dialog).toContainText("You can undo it right after.");
        // Nothing to stop from here: a plain Delete, no Stop and delete.
        await expect(page.locator(id("confirm-delete-confirm"))).toHaveText("Delete");
        await expect(page.locator(id("confirm-delete-alternate"))).toHaveCount(0);
        await parkPointer(page);
        await settle(page);
        await page.screenshot({
          path: join(DIR, `delete-disconnected-confirm-${size}-${theme}.png`),
        });
      });
    }
  });
}
