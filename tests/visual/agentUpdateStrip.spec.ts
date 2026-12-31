/**
 * #7039: the agent update strip says what its button does. With sessions open
 * on the agent the primary reads "Update when sessions close", the note only
 * counts the sessions and their names sit in a collapsed list under the
 * buttons; with none open it reads "Restart agent and update". In the 200px
 * sidebar at 800x600 the primary stays in view, collapsed and expanded.
 * The agent's row beside its update marker keeps a readable name in that
 * sidebar (#7884): a head of at least four characters and a drawn "…", never
 * `Rfirewall`.
 * #7883: an update waiting on sessions that may never close has a way forward:
 * "Stop sessions and update now…" asks first, naming every session that ends
 * and who holds it, and the waiting strip says what it waits for.
 * 800x600 and 1280x800, dark and light. Screenshots and `index.json` land in
 * screens/agent-update-strip/ for review.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "agent-update-strip");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const AGENT = "agent-lab";
/** `SIDEBAR_MIN_WIDTH` in `app/src/hooks/useSidebarResize.ts`. */
const SIDEBAR_MIN_WIDTH = 200;
const id = (testId: string) => `[data-testid="${testId}"]`;

/** The run-20261208T232906Z sessions: three long names (agent.update-notice.narrow). */
const SESSIONS = [
  "sys-pr-agent-polish-ce15a8fc · Bash",
  "sys-pr-agent-c2e26391 · Bash",
  "sys-sys-pr-agent-life-d2d3ecb8 · Bash",
].map((title, i) => ({
  sessionId: `s${i + 1}`,
  title,
  type: "shell",
  status: "running",
  attached: false,
}));

/** Every session on the agent's host, by who holds it (#7883). */
const HOST_SESSIONS = SESSIONS.map((s, i) => ({
  sessionId: s.sessionId,
  title: s.title,
  type: "shell",
  status: "running",
  createdAt: "2026-12-17T08:00:00Z",
  lastActivity: "2026-12-17T08:00:00Z",
  holder: (["self", "none", "other"] as const)[i],
  definitionId: null,
}));

const STATES = {
  waiting:
    "Three sessions are open on the agent: does a click update now or later, and is the " +
    "button in view?",
  "waiting-expanded":
    "The same strip with its session list opened: which sessions does it wait for?",
  idle: "No session is open: the button restarts the agent and updates now.",
  "stop-now-confirm": "The user wants the update now: which sessions end, and who else loses one?",
  "waiting-for":
    "The update waits: for how many sessions, which of them this termiHub does not show, " +
    "and how to end them now?",
} as const;
type State = keyof typeof STATES;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(
  page: Page,
  theme: string,
  withSessions: boolean,
  answers: Record<string, unknown> = {}
): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(
    ({ agent, sessions, answers }) => {
      window.__VISUAL_SCENARIO__ = {
        populated: true,
        answers,
        ...(sessions.length ? { agentSessions: { [agent]: sessions } } : {}),
      };
    },
    { agent: AGENT, sessions: withSessions ? SESSIONS : [], answers }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(
    ({ t, agent, width }) => {
      const store = window.__visual.store.getState() as unknown as {
        sidebarView: string;
        setSidebarView(view: string): void;
        setSidebarWidth(width: number): void;
        setAgentUpdateAvailable(id: string, update: Record<string, unknown>): void;
      };
      if (store.sidebarView !== "connections") store.setSidebarView("connections");
      store.setSidebarWidth(width);
      store.setAgentUpdateAvailable(agent, {
        currentVersion: "0.1.0",
        availableVersion: "99.0.0",
        staged: true,
      });
      window.__visual.applyTheme(t);
    },
    { t: theme, agent: AGENT, width: SIDEBAR_MIN_WIDTH }
  );
  await page.locator(id(`agent-update-banner-${AGENT}`)).waitFor();
  await settle(page);
}

/** How many characters of a cut name's head stay readable before its "…" (#7884). */
const MIN_HEAD_CHARS = 4;

/**
 * Whether the agent's name keeps a readable start (#7884): the box that draws
 * its first characters (a cut head, a name cut at its end, or its first line)
 * is wide enough for `MIN_HEAD_CHARS` of them and a "…".
 */
async function nameHasReadableHead(page: Page): Promise<{ ok: boolean; detail: string }> {
  return page.locator(id(`agent-name-${AGENT}`)).evaluate((label, minChars) => {
    // A name cut in its middle draws its start in the head; an uncut one is whole.
    const start = label.querySelector<HTMLElement>(".ui-truncate__head") ?? (label as HTMLElement);
    const text = start.textContent ?? "";
    const probe = document.createElement("span");
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
    probe.textContent = `${Array.from(text).slice(0, minChars).join("")}…`;
    start.appendChild(probe);
    const needed = probe.getBoundingClientRect().width;
    probe.remove();
    const given = start.getBoundingClientRect().width;
    const cut = start.scrollWidth > start.clientWidth;
    const ellipsis = getComputedStyle(start).textOverflow === "ellipsis";
    const ok = given + 0.5 >= needed && (!cut || ellipsis);
    return { ok, detail: `${start.className}: ${given}px for ${needed}px, cut=${cut}` };
  }, MIN_HEAD_CHARS);
}

/** Whether `el` shows whole inside the window and every clipping ancestor. */
async function fullyInView(el: Locator): Promise<boolean> {
  return el.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const inside = (r: DOMRect | { top: number; bottom: number; left: number; right: number }) =>
      box.top >= r.top - 1 &&
      box.bottom <= r.bottom + 1 &&
      box.left >= r.left - 1 &&
      box.right <= r.right + 1;
    if (!inside({ top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth })) {
      return false;
    }
    for (let p = node.parentElement; p; p = p.parentElement) {
      const style = getComputedStyle(p);
      if (/(auto|scroll|hidden|clip)/.test(style.overflowY) && !inside(p.getBoundingClientRect())) {
        return false;
      }
    }
    return true;
  });
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: WINDOWS.flatMap((w) =>
          THEMES.map((theme) => `${name}--${w.width}x${w.height}--${theme}.png`)
        ),
      })),
      null,
      2
    )}\n`
  );
});

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of THEMES) {
    test.describe(`agent update strip at ${size}, ${theme}`, () => {
      test.use({ viewport });

      const apply = (page: Page) => page.locator(id(`agent-update-banner-apply-${AGENT}`));

      async function shot(page: Page, state: State): Promise<void> {
        await settle(page);
        await page.screenshot({ path: join(DIR, `${state}--${size}--${theme}.png`) });
        const issues = await page.evaluate(auditLayout, {
          root: id(`agent-update-banner-${AGENT}`),
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues, state).toEqual([]);
        const name = await nameHasReadableHead(page);
        expect.soft(name.ok, `the agent's name keeps a readable head: ${name.detail}`).toBe(true);
      }

      /** The row's mark is the amber update dot a plugin row shows, not a triangle (#8256). */
      async function expectUpdateDot(page: Page): Promise<void> {
        const mark = page.locator(id(`agent-state-${AGENT}`));
        await expect(mark).toHaveAttribute("data-mark", "update");
        await expect(mark.locator(".status-dot--notice")).toHaveCount(1);
        await expect(mark.locator("svg")).toHaveCount(0);
      }

      test("waiting", async ({ page }) => {
        await boot(page, theme, true);
        await expectUpdateDot(page);
        await expect(apply(page)).toHaveText("Update when sessions close");
        await expect(page.locator(id(`agent-update-banner-note-${AGENT}`))).toHaveText(
          "Waits for 3 open sessions to close."
        );
        await expect(page.locator(id(`agent-update-banner-sessions-${AGENT}`))).not.toHaveAttribute(
          "open"
        );
        await expect(page.locator(id(`agent-update-banner-${AGENT}`))).not.toContainText(
          "keep running"
        );
        expect(await fullyInView(apply(page)), "the primary is in view").toBe(true);
        await shot(page, "waiting");
      });

      test("waiting-expanded", async ({ page }) => {
        await boot(page, theme, true);
        await page.locator(id(`agent-update-banner-sessions-toggle-${AGENT}`)).click();
        await expect(page.locator(id(`agent-update-banner-session-${AGENT}-2`))).toBeVisible();
        // A cut name shows in the shared tooltip, never a native title (#9896).
        const first = page.locator(id(`agent-update-banner-session-${AGENT}-0`));
        await expect(first).not.toHaveAttribute("title");
        await expect(first.locator("[title]")).toHaveCount(0);
        // Opening the list never pushes the primary out of view: it sits above.
        expect(await fullyInView(apply(page)), "the primary is in view").toBe(true);
        await shot(page, "waiting-expanded");
      });

      const stopNow = (page: Page) => page.locator(id(`agent-update-banner-stop-now-${AGENT}`));
      const hostSessions = {
        list_agent_host_sessions: { supported: true, sessions: HOST_SESSIONS },
      };

      test("stop-now-confirm", async ({ page }) => {
        await boot(page, theme, true, hostSessions);
        await expect(stopNow(page)).toHaveText("Stop sessions and update now…");
        // Under the session list: at 800x600 the pane scrolls to it; the primary stays above.
        // Scrolled the least that shows it, as a user scrolling down or tabbing to it does.
        // Playwright's scrollIntoViewIfNeeded centres it instead, which since the one
        // sidebar header (#7904) left the shorter agents pane 2px short of the primary.
        await stopNow(page).evaluate((el) => el.scrollIntoView({ block: "nearest" }));
        expect(await fullyInView(stopNow(page)), "the link scrolls into view").toBe(true);
        expect(await fullyInView(apply(page)), "the primary stays in view").toBe(true);
        await stopNow(page).click();
        const dialog = page.locator(id(`agent-update-stop-now-confirm-${AGENT}`));
        await expect(dialog).toContainText(`Stop 3 sessions and update`);
        await expect(
          page.locator(`${id(`agent-update-stop-now-confirm-${AGENT}-list`)} li`)
        ).toHaveCount(3);
        await expect(dialog).toContainText("used by another termiHub");
        await shot(page, "stop-now-confirm");
      });

      test("waiting-for", async ({ page }) => {
        await boot(page, theme, true, {
          ...hostSessions,
          request_agent_deferred_update: { applied: false, activeSessions: 3 },
        });
        await apply(page).click();
        await page.locator(id(`agent-update-confirm-${AGENT}-confirm`)).click();
        await expect(page.locator(id(`agent-update-banner-${AGENT}`))).toHaveAttribute(
          "data-state",
          "waiting"
        );
        await expect(page.locator(id(`agent-update-banner-waits-for-${AGENT}`))).toHaveText(
          "Waits for 3 sessions (1 open here, 1 unattached, 1 in another termiHub)."
        );
        expect(await fullyInView(stopNow(page)), "the link is in view").toBe(true);
        await shot(page, "waiting-for");
      });

      test("idle", async ({ page }) => {
        await boot(page, theme, false);
        await expectUpdateDot(page);
        await expect(apply(page)).toHaveText("Restart agent and update");
        await expect(page.locator(id(`agent-update-banner-sessions-${AGENT}`))).toHaveCount(0);
        expect(await fullyInView(apply(page)), "the primary is in view").toBe(true);
        await shot(page, "idle");
      });
    });
  }
}
