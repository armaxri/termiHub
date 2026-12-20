/**
 * #8042: in the 200 px sidebar a connected agent with an id-like name, an
 * update waiting and an unverified install read "S…" beside its markers. The
 * name keeps a readable start (4+ characters) and its kept end, cut in its
 * middle like every other row, at rest, on hover and with keyboard focus.
 *
 * #8251: the agent header is the shared one-line row. Its unverified install
 * and its update are its one mark, the warning triangle (the unverified install
 * outranks the update's amber dot, #8256), whose tooltip says both; its
 * "+" and "…" are the shared hover actions, hidden at rest and the shared
 * row-action size (#8050), so on hover and focus the name still shows 8+ of
 * its characters (start and kept end together). Dark and light.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts agentNameRoom --workers=1`.
 * The shots land in `test-results/screens/agent-name-room/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { boot, CAPTURE_THEMES, id, restPointer, settle, showSidebar } from "./captureKit";
import { SCREENS } from "./surfaces";

const DIR = join(SCREENS, "agent-name-room");
const AGENT = "agent-lab";
/** The product run's agent (run 20261217T111746Z, agent.update-notice.narrow). */
const NAME = "sys-pr-agent-update-1876caf9";
/** `SIDEBAR_MIN_WIDTH` in `app/src/hooks/useSidebarResize.ts`. */
const SIDEBAR_MIN_WIDTH = 200;
/** The fewest characters of the name's start a user must read (#7884). */
const MIN_HEAD_CHARS = 4;
/** The fewest characters of the name's kept end (`MIN_ONE_LINE_TAIL_CHARS`). */
const MIN_TAIL_CHARS = 3;
/** The fewest name characters (start and kept end) with the "+" shown (#8050). */
const MIN_REVEALED_CHARS = 8;
/** `--control-height-sm`: the shared row-action button's (and hit target's) size. */
const ROW_ACTION_SIZE = 24;

test.use({ viewport: { width: 800, height: 600 } });

/** What the agent row leaves of its name before the first thing shown beside it. */
interface NameRoom {
  /** Characters of the name's start drawn before the first marker or action. */
  readable: number;
  /** The kept end after the "…", empty when the name is cut at its end. */
  tail: string;
  /** Whether that kept end ends before the first marker or action. */
  tailClear: boolean;
  /** The name as rendered. */
  shown: string;
}

/**
 * Runs in the browser: for the agent's header row, count the characters of
 * its name's start drawn before the first marker or action shown after the
 * name, and read the kept end.
 */
function agentNameRoom(agentId: string): NameRoom {
  const label = document.querySelector<HTMLElement>(`[data-testid="agent-name-${agentId}"]`);
  const row = label?.closest<HTMLElement>(".agent-header");
  if (!label || !row) return { readable: 0, tail: "", tailClear: false, shown: "" };
  const shownAt = (el: HTMLElement): boolean => {
    for (let n: HTMLElement | null = el; n && n !== row; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0)
        return false;
    }
    return el.getBoundingClientRect().width > 0;
  };
  const start = label.getBoundingClientRect().left;
  let limit = label.getBoundingClientRect().right;
  const after = row.querySelectorAll<HTMLElement>(".tree-row-mark, .ui-row-actions");
  for (const el of Array.from(after)) {
    const b = el.getBoundingClientRect();
    if (b.left <= start || !shownAt(el)) continue;
    limit = Math.min(limit, b.left);
  }
  const head = label.querySelector<HTMLElement>(".ui-truncate__head") ?? label;
  // A head cut with text-overflow draws its "…" over the end of its box: a
  // character under it is not readable.
  let ellipsis = 0;
  if (head.scrollWidth > head.clientWidth) {
    const ctx = document.createElement("canvas").getContext("2d");
    if (ctx) {
      ctx.font = getComputedStyle(head).font;
      ellipsis = ctx.measureText("…").width;
    }
  }
  const headRight = Math.min(
    limit,
    head.getBoundingClientRect().left + head.clientWidth - ellipsis
  );
  let readable = 0;
  const walker = document.createTreeWalker(head, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? "";
    for (let i = 0; i < text.length; i++) {
      if (!text[i].trim()) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const cb = range.getBoundingClientRect();
      if (cb.width > 0 && cb.right <= headRight + 0.5) readable++;
    }
  }
  const tailEl = label.querySelector<HTMLElement>(".ui-truncate__tail");
  const tail = tailEl?.textContent ?? "";
  const tailClear = !tailEl || tailEl.getBoundingClientRect().right <= limit + 0.5;
  return { readable, tail, tailClear, shown: label.textContent ?? "" };
}

/** Boot with the product run's agent: long id-like name, unverified, update staged. */
async function bootNarrowAgent(page: Page, theme: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await boot(page, { populated: true, labAgent: { name: NAME, unverifiedInstall: true } }, theme);
  await showSidebar(page, "connections");
  await page.evaluate(
    ({ agent, width }) => {
      const store = window.__visual.store.getState() as unknown as {
        setSidebarWidth(width: number): void;
        setAgentUpdateAvailable(id: string, update: Record<string, unknown>): void;
      };
      store.setSidebarWidth(width);
      store.setAgentUpdateAvailable(agent, {
        currentVersion: "0.1.0",
        availableVersion: "99.0.0",
        staged: true,
      });
    },
    { agent: AGENT, width: SIDEBAR_MIN_WIDTH }
  );
  // Both in the row's one mark: the unverified install's warning triangle, whose
  // words say the update too (#8251, #8256).
  const mark = page.locator(id(`agent-state-${AGENT}`));
  await expect(mark).toBeVisible();
  await expect(mark).toHaveAttribute("data-mark", "warning");
  await expect(mark).toHaveAttribute("aria-label", /verified agent[\s\S]*Update to v99\.0\.0/);
  await settle(page);
  await page.waitForTimeout(200);
}

async function expectNameRoom(page: Page, state: string, minChars = 0): Promise<void> {
  const room = await page.evaluate(agentNameRoom, AGENT);
  const what = `${state}: "${room.shown}"`;
  const tailChars = Array.from(room.tail.replace(/^…/u, "")).length;
  expect
    .soft(room.readable, `${what} keeps a readable start`)
    .toBeGreaterThanOrEqual(MIN_HEAD_CHARS);
  expect.soft(tailChars, `${what} keeps its end`).toBeGreaterThanOrEqual(MIN_TAIL_CHARS);
  expect.soft(room.tailClear, `${what}: its end shows before the markers`).toBe(true);
  expect
    .soft(room.readable + tailChars, `${what} shows ${minChars}+ of its characters`)
    .toBeGreaterThanOrEqual(minChars);
}

/**
 * The "+" is the connection tree's row-action size (#8050): no larger, and no
 * smaller than the shared hit target.
 */
async function expectRowActionSize(page: Page): Promise<void> {
  for (const testId of [`agent-new-connection-${AGENT}`]) {
    const box = await page.locator(id(testId)).boundingBox();
    expect.soft(box?.width, `${testId} width`).toBe(ROW_ACTION_SIZE);
    expect.soft(box?.height, `${testId} height`).toBe(ROW_ACTION_SIZE);
  }
}

/** Whether the action is drawn (not hidden by the shared reveal). */
async function actionShown(page: Page, testId: string): Promise<boolean> {
  return page.locator(id(testId)).evaluate((btn) => {
    for (let n: HTMLElement | null = btn as HTMLElement; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0)
        return false;
    }
    return btn.getBoundingClientRect().width > 0;
  });
}

/**
 * Narrow, the shared row keeps one action beside its name (#8026, #8251): the
 * "+" shows and the "…" steps back, as on every tree row; right-click and
 * Shift+F10 still open the same menu.
 */
async function expectNarrowActions(page: Page, when: string): Promise<void> {
  const plus = `agent-new-connection-${AGENT}`;
  const more = `agent-more-${AGENT}`;
  expect.soft(await actionShown(page, plus), `${plus} shows ${when}`).toBe(true);
  expect.soft(await actionShown(page, more), `${more} steps back ${when}`).toBe(false);
}

for (const theme of CAPTURE_THEMES) {
  test.describe(`agent name room at ${SIDEBAR_MIN_WIDTH}px, ${theme}`, () => {
    test("at rest", async ({ page }) => {
      await bootNarrowAgent(page, theme);
      await restPointer(page);
      await settle(page);
      for (const testId of [`agent-new-connection-${AGENT}`, `agent-more-${AGENT}`])
        expect.soft(await actionShown(page, testId), `${testId} is hidden at rest`).toBe(false);
      await expectNameRoom(page, "at rest");
      await page
        .locator(id("sidebar"))
        .screenshot({ path: join(DIR, `rest--${theme}.png`), animations: "disabled" });
    });

    test("hovered", async ({ page }) => {
      await bootNarrowAgent(page, theme);
      await page.locator(id(`agent-header-${AGENT}`)).hover();
      await settle(page);
      await expectNarrowActions(page, "on hover");
      await expectNameRoom(page, "hovered", MIN_REVEALED_CHARS);
      await expectRowActionSize(page);
      await page
        .locator(id("sidebar"))
        .screenshot({ path: join(DIR, `hover--${theme}.png`), animations: "disabled" });
    });

    test("keyboard focus", async ({ page }) => {
      await bootNarrowAgent(page, theme);
      await restPointer(page);
      // Keyboard focus on the agent's row reveals its actions, as on every row.
      await page.locator(id(`agent-row-${AGENT}`)).focus();
      await settle(page);
      await expect(page.locator(id(`agent-row-${AGENT}`))).toBeFocused();
      await expectNarrowActions(page, "on focus");
      await expectNameRoom(page, "focused", MIN_REVEALED_CHARS);
      await expectRowActionSize(page);
      await page
        .locator(id("sidebar"))
        .screenshot({ path: join(DIR, `focus--${theme}.png`), animations: "disabled" });
    });
  });
}
