/**
 * #10239: Recent's quick-connect field in the states the toolbar spec does not
 * capture (sidebarToolbarLayout.spec.ts shows it at rest, open and typed): the
 * error line under the field for each reason it refuses a target (no host, a
 * port out of range, a scheme it does not open, no user and no default user),
 * and the suggestion list with three matching sessions. Each at the default
 * window and at the minimum window with the sidebar at its minimum width, in
 * dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts quickConnectStates --workers=1`.
 * The shots land in `test-results/screens/quick-connect/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "./visualTest";

import {
  boot,
  type ByDesign,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  settle,
  showSidebar,
} from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";
import { RECENT_SESSIONS } from "./harness/recentSessions";
import { sizeSidebarToMin } from "./sidebarSize";

const SIDEBAR = id("sidebar");
const INPUT = id("quick-connect-input");
const ERROR = id("quick-connect-error");
const SUGGESTIONS = id("quick-connect-suggestions");

const NOW = Date.parse("2026-12-19T12:00:00Z");
const HOUR = 3_600_000;

/** An SSH session in Recent, as `get_session_history` sends it. */
function sshSession(username: string, host: string, hoursAgo: number) {
  return {
    dedupKey: `ssh:${username}@${host}:22`,
    title: `${username}@${host}`,
    connectionType: "ssh",
    config: { type: "ssh", config: { host, username, port: 22 } },
    firstUsed: NOW - (hoursAgo + 24) * HOUR,
    lastUsed: NOW - hoursAgo * HOUR,
    useCount: 1,
    pinned: false,
    promoted: false,
  };
}

/** Recent with three more SSH sessions whose hosts match "prod", one with a long name. */
const SCENARIO: VisualScenario = {
  answers: {
    get_session_history: [
      ...RECENT_SESSIONS,
      sshSession("ops", "prod-web-01", 5),
      sshSession("deploy", "prod-api-gateway-frankfurt-02.example.com", 8),
    ],
  },
};

// The words of app/src/utils/quickConnect.ts. Not imported: that module pulls
// in the app store, which does not load under Node.
const QUICK_CONNECT_NO_HOST = "Enter a host to connect to, e.g. user@host or host:port";
const QUICK_CONNECT_BAD_PORT = "Port must be a number from 1 to 65535";
const QUICK_CONNECT_NO_USER = "Add user@ or set a default user in Settings";

/** What each typed text makes the field say when Enter is pressed. */
const ERRORS = {
  "error-no-host": { typed: "root@", says: QUICK_CONNECT_NO_HOST },
  "error-bad-port": { typed: "db01:99999", says: QUICK_CONNECT_BAD_PORT },
  "error-scheme": {
    typed: "rdp://build-win",
    says: "Quick connect opens SSH only; create an RDP connection for rdp://",
  },
  "error-no-user": { typed: "db01", says: QUICK_CONNECT_NO_USER },
} as const;

type ErrorState = keyof typeof ERRORS;

const STATES: Record<ErrorState | "suggestions", string> = {
  "error-no-host": "Quick connect to “root@” with no host: what is missing, and how do I type it?",
  "error-bad-port": "Quick connect to a port over 65535: is it clear the port is wrong?",
  "error-scheme":
    "Paste an rdp:// address into quick connect: why is it refused, and what do I do instead?",
  "error-no-user":
    "Quick connect to a host without a user and no default user: where do I add one?",
  suggestions:
    "Type part of a host I used before: can I tell the three matching sessions apart, and pick one?",
};

const CAPTURES = new CaptureSet("quick-connect", STATES);

/**
 * The suggestion list is a popup over the sidebar: its text lies over the
 * search and the Recent rows under it (the history rows' cut names among them).
 */
const LIST_COVERS_SIDEBAR: ByDesign[] = [
  {
    kind: "text-overlap",
    match: /overlaps \[data-testid=recent-sessions?-/,
    why: "the suggestion popup covers the search and the rows under it",
  },
  {
    kind: "text-overlap",
    match: /overlaps text "[^"]*" of span\.ui-truncate__(head|tail)/,
    why: "the suggestion popup covers the cut names of the rows under it",
  },
];

test.beforeAll(() => CAPTURES.writeIndex());

/** Open Recent and its quick-connect field, the sidebar at its minimum in the small window. */
async function openQuickConnect(page: Page, width: number): Promise<void> {
  if (width <= 800) await sizeSidebarToMin(page);
  await showSidebar(page, "recent-sessions");
  await page.locator(id("recent-sessions-list")).waitFor();
  await page.locator(id("recent-sessions-quick-connect")).click();
  await expect(page.locator(INPUT)).toBeFocused();
  await settle(page);
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`quick connect at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      for (const state of Object.keys(ERRORS) as ErrorState[]) {
        test(`Quick connect refuses: ${state}`, async ({ page }) => {
          await boot(page, SCENARIO, theme);
          await openQuickConnect(page, win.width);
          await page.locator(INPUT).fill(ERRORS[state].typed);
          await page.keyboard.press("Enter");

          // The reason shows under the field, tied to it, and the field keeps
          // the typed text and the focus so it can be fixed in place (#9356).
          const error = page.locator(ERROR);
          await expect(error).toHaveText(ERRORS[state].says);
          await expect(error).toBeVisible();
          await expect(page.locator(INPUT)).toHaveValue(ERRORS[state].typed);
          await expect(page.locator(INPUT)).toBeFocused();
          await expect(page.locator(INPUT)).toHaveAttribute(
            "aria-describedby",
            (await error.getAttribute("id"))!
          );
          // Nothing opened: a refused target starts no session.
          await expect(page.locator(id("quick-connect-suggestions"))).toHaveCount(0);
          // The line reads in full inside the sidebar, not cut at its edge.
          const fit = await error.evaluate((el) => {
            const sidebar = el.closest('[data-testid="sidebar"]')!.getBoundingClientRect();
            const box = el.getBoundingClientRect();
            return {
              inside: box.left >= sidebar.left - 1 && box.right <= sidebar.right + 1,
              cut: el.scrollWidth > el.clientWidth + 1,
            };
          });
          expect(fit, `${state}: the error line fits the sidebar`).toEqual({
            inside: true,
            cut: false,
          });
          // The strip keeps its field row (#10255): the "…" stays beside the
          // field, and the reason takes its own full-width row beneath both.
          const rows = await page.evaluate(
            ([input, more, err]) => {
              const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
              const field = box(input);
              const dots = box(more);
              const line = box(err);
              return {
                dotsInFieldRow:
                  Math.abs(dots.top + dots.height / 2 - (field.top + field.height / 2)) <= 1,
                errorBelowRow: line.top >= Math.max(field.bottom, dots.bottom) - 1,
                errorUnderDots: line.right >= dots.right - 1,
              };
            },
            [INPUT, id("recent-sessions-toolbar-overflow"), ERROR] as const
          );
          expect(rows, `${state}: the "…" stays in the field row`).toEqual({
            dotsInFieldRow: true,
            errorBelowRow: true,
            errorUnderDots: true,
          });
          await restPointer(page);
          await CAPTURES.shoot(page, state, win, theme, SIDEBAR);
        });
      }

      test("Quick connect suggests three matching sessions", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openQuickConnect(page, win.width);
        await page.keyboard.type("prod");
        const list = page.locator(SUGGESTIONS);
        await expect(list).toBeVisible();
        const options = list.getByRole("option");
        await expect(options).toHaveCount(3);
        await expect(options.nth(0)).toContainText("admin@prod-db");
        await expect(options.nth(1)).toContainText("ops@prod-web-01");
        await expect(options.nth(2)).toContainText("deploy@prod-api-gateway");
        // Nothing highlighted until the arrow keys move into the list (#4330).
        await expect(page.locator(INPUT)).not.toHaveAttribute("aria-activedescendant", /.+/);
        await expect(page.locator(ERROR)).toHaveCount(0);
        await restPointer(page);
        await CAPTURES.shoot(page, "suggestions", win, theme, SIDEBAR, LIST_COVERS_SIDEBAR);
      });
    });
  }
}
