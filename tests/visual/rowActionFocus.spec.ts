/**
 * #6853: a sidebar row's hover-revealed action, focused from the keyboard, never
 * draws its focus ring over the row's name, and the name never runs on under
 * the revealed actions. Each monitor, service and automation row in turn gets
 * keyboard focus on the action nearest its name (the first one revealed), each
 * connection row focus on itself (its Connect is not in the tab order), and the
 * shared layout audit checks the sidebar for text under a control or its ring. 800x600 at the minimum sidebar width, in
 * the dark theme and High contrast dark (a 3px ring).
 *
 * Connection rows (#8026), and the automation, monitor and service rows, which
 * are the same tree row (#8097, #8114): the row itself takes focus, and the
 * name keeps a readable start (4+ characters) and its whole kept tail before
 * the first action shown beside it, as at rest (#8135: the shared cut keeps a
 * shorter tail first).
 *
 * The name's start is measured on a Linux-like budget (run 50488966423): a
 * cut head drawn at {@link LINUX_TEXT_SCALE} of its width still keeps the
 * layout audit's ~4 characters, so a head that only fits macOS's narrower
 * text fails here as it would in CI.
 *
 * Schedules and Workspaces too (#8146): a schedule's action is the icon
 * button a monitor uses, never a switch. Recent sessions and Plugins too
 * (#8147), seeded with rows.
 *
 * Remote agents' headers too (#8251): the shared row, its one action and "…".
 * They are tree items of one roving Remote agents tree (#8593): the section is
 * one Tab stop, arrows move across saved connections and agents, and a failed
 * agent's steps are reached by Tab from its own focused row only.
 *
 * Every tree row (#8115): its inline actions read star, action, "…" and keep
 * the same slots hovered, focused and selected, at the minimum width and at
 * 280px, where the "…" shows beside the row's action.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts rowActionFocus --workers=1`.
 * The shots land in `test-results/screens/row-action-focus/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import { RECENT_SESSIONS } from "./harness/recentSessions";
import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { rowActionOrderProblems, shownRowActions, type ShownRowAction } from "./sharedRowAudit";
import { setSidebarWidth, sizeSidebarToMin } from "./sidebarSize";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "row-action-focus");
const THEMES = ["dark", "high-contrast-dark"];

test.use({ viewport: { width: 800, height: 600 } });

const SIDEBARS = [
  // A connection row's Connect is not in the tab order: the row itself takes
  // keyboard focus and reveals Connect beside its name (#6632).
  { name: "connections", view: "connections", rows: "[data-testid^=connection-item-]" },
  // A remote agent's header is the shared row too (#8251): the row takes
  // focus and reveals its one action and "…".
  { name: "agents", view: "connections", rows: "[data-agent-row]" },
  // A monitor or service row is the connection tree's row too (#8114).
  { name: "network-tools", view: "network-tools", rows: "[data-testid^=monitor-row-]" },
  { name: "services", view: "services", rows: "[data-testid^=tunnel-item-]" },
  // An automation row is the connection tree's row (#8097): the same.
  { name: "automations", view: "automations", rows: "[data-testid^=automation-item-]" },
  // A schedule row's action is an icon button, as a monitor's (#8146), and a
  // workspace row's Launch: the same tree row, the same slots.
  {
    name: "schedules",
    view: "automations",
    rows: "[data-testid^=schedule-item-]",
    // The Schedules section starts collapsed.
    open: "[data-testid=schedules-section-toggle]",
  },
  { name: "workspaces", view: "workspaces", rows: "[data-testid^=workspace-item-]" },
  // Recent sessions and Plugins are the same tree row too (#8147): a recent
  // row's Connect is the Connections ▷; a plugin row has only its "…".
  {
    name: "recent",
    view: "recent-sessions",
    rows: "[data-testid^=recent-session-]:is([role=treeitem])",
    scenario: { answers: { get_session_history: RECENT_SESSIONS } },
  },
  {
    name: "plugins",
    view: "plugins",
    rows: "[data-testid^=plugin-row-]",
    scenario: { installedPlugins: true },
    moreOnly: true,
  },
] as const;

/** What a focused connection row leaves of its name before its actions (#8026). */
interface NameRoom {
  /** Characters of the name's start drawn before the first shown action. */
  readable: number;
  /** Whether a middle cut's kept tail ends before the first shown action. */
  tailClear: boolean;
  /** The row's name, as rendered. */
  name: string;
  /**
   * Room (px) between the row's mark and the first action shown after it; `0`
   * without a mark. The mark steps left of the shown actions only, never a
   * slot further, which the name would lose (plugins: "Sysl…", run 50473903973).
   */
  markGap: number;
  /**
   * The cut head's drawn width (px) scaled to Linux's text ({@link LINUX_TEXT_SCALE}),
   * less the layout audit's minimum (~4 characters, `4 × 0.6em`): below `0`
   * the head would read as a stub on Linux. `0` when the head is not cut or
   * shows its first word whole, as the audit allows.
   */
  headShort: number;
}

/**
 * How much narrower Linux, which hints glyphs to whole pixels, may draw a cut
 * head than macOS: run 50488966423 drew `Sysl…` 27px wide where macOS draws
 * it 29.4px, under the audit's 28.8px minimum on Linux only. The name room is
 * measured against this budget, so a head that only fits on macOS's text
 * fails here too, never only in CI.
 */
const LINUX_TEXT_SCALE = 0.9;

/** The most room a mark may leave before the shown actions (a spacing step). */
const MARK_GAP_MAX = 8;

/**
 * Runs in the browser: for the focused connection row, count the characters
 * of its name's start drawn before the first action shown beside it, and
 * check its cut name's kept tail ends before that action.
 */
function connectionNameRoom(scale: number): NameRoom {
  const row = document.activeElement?.closest<HTMLElement>(".connection-tree__item-row");
  const name = row?.querySelector<HTMLElement>(".connection-tree__label");
  if (!row || !name) return { readable: 0, tailClear: false, name: "", markGap: 0, headShort: 0 };
  let limit = name.getBoundingClientRect().right;
  for (const el of Array.from(row.querySelectorAll<HTMLElement>(":scope > .ui-row-actions"))) {
    const cs = getComputedStyle(el);
    const b = el.getBoundingClientRect();
    if (cs.display === "none" || parseFloat(cs.opacity) === 0 || b.width === 0) continue;
    limit = Math.min(limit, b.left);
  }
  const head = name.querySelector<HTMLElement>(".ui-truncate__head") ?? name;
  const headRight = head.getBoundingClientRect().left + head.clientWidth;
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
      if (cb.width > 0 && cb.right <= Math.min(limit, headRight) + 0.5) readable++;
    }
  }
  const tail = name.querySelector<HTMLElement>(".ui-truncate__tail");
  const tailClear = !tail || tail.getBoundingClientRect().right <= limit + 0.5;
  const mark = row.querySelector<HTMLElement>(".tree-row-mark");
  const markRight = mark ? mark.getBoundingClientRect().right : 0;
  let actionLeft = Infinity;
  for (const el of Array.from(row.querySelectorAll<HTMLElement>(":scope > .ui-row-actions"))) {
    const cs = getComputedStyle(el);
    const b = el.getBoundingClientRect();
    if (cs.display === "none" || parseFloat(cs.opacity) === 0 || b.width === 0) continue;
    if (b.left >= markRight - 0.5) actionLeft = Math.min(actionLeft, b.left);
  }
  const markGap = mark && Number.isFinite(actionLeft) ? Math.round(actionLeft - markRight) : 0;
  // The layout audit's truncated-text rule, on a Linux-like width budget.
  let headShort = 0;
  const cut =
    getComputedStyle(head).textOverflow === "ellipsis" && head.scrollWidth > head.clientWidth;
  const text =
    head.firstChild?.nodeType === Node.TEXT_NODE ? (head.firstChild.textContent ?? "") : "";
  const space = text.search(/\s/u);
  let firstWordShown = false;
  if (head.firstChild && space > 0 && space <= 10) {
    const range = document.createRange();
    range.setStart(head.firstChild, 0);
    range.setEnd(head.firstChild, space);
    firstWordShown =
      range.getBoundingClientRect().right <= head.getBoundingClientRect().right + 0.5;
  }
  if (cut && !firstWordShown) {
    const em = parseFloat(getComputedStyle(head).fontSize) || 13;
    const short = head.clientWidth * scale - 4 * em * 0.6;
    if (short < 0) headShort = Number(short.toFixed(1));
  }
  return { readable, tailClear, name: name.textContent ?? "", markGap, headShort };
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await page.waitForTimeout(100);
}

async function boot(
  page: Page,
  theme: string,
  view: string,
  width?: number,
  scenario?: VisualScenario
): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  if (scenario) {
    await page.addInitScript((s) => {
      window.__VISUAL_SCENARIO__ = s;
    }, scenario);
  }
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(
    ([t, v]) => {
      const state = window.__visual.store.getState() as unknown as {
        sidebarView: string;
        sidebarCollapsed: boolean;
        setSidebarView(view: string): void;
      };
      if (state.sidebarView !== v || state.sidebarCollapsed) state.setSidebarView(v);
      window.__visual.applyTheme(t);
    },
    [theme, view] as const
  );
  await page.locator("[data-testid=sidebar]").waitFor();
  if (width === undefined) await sizeSidebarToMin(page);
  else await setSidebarWidth(page, width);
  await settle(page);
}

/** Show the list's rows: open its section when it starts collapsed. */
async function showRows(page: Page, list: (typeof SIDEBARS)[number]): Promise<void> {
  if ("open" in list) await page.locator(list.open).click();
  await page.locator(list.rows).first().waitFor();
  await settle(page);
}

/** Mark every row matching `rows` (each row takes focus itself); how many were marked. */
function markActions(rows: string): number {
  let n = 0;
  for (const row of Array.from(document.querySelectorAll<HTMLElement>(rows))) {
    row.dataset.rowActionFocus = String(n++);
  }
  return n;
}

for (const theme of THEMES) {
  for (const entry of SIDEBARS) {
    const { name: list, view, rows } = entry;
    test(`${list}: a focused row action's ring leaves the name clear (${theme})`, async ({
      page,
    }) => {
      await boot(page, theme, view, undefined, "scenario" in entry ? entry.scenario : undefined);
      await showRows(page, entry);
      const count = await page.evaluate(markActions, rows);
      expect(count, `${list} has rows with actions`).toBeGreaterThan(0);
      for (let i = 0; i < count; i++) {
        const button = page.locator(`[data-row-action-focus="${i}"]`);
        // Keyboard focus, so :focus-visible draws the ring.
        await button.evaluate((el) => (el as HTMLElement).focus());
        await page.keyboard.press("Shift");
        await settle(page);
        await page
          .locator("[data-testid=sidebar]")
          .screenshot({ path: join(DIR, `${list}--${theme}--row-${i}.png`) });
        const issues = await page.evaluate(auditLayout, {
          root: "[data-testid=sidebar]",
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues, `${list} row ${i} focused`).toEqual([]);
        const room = await page.evaluate(connectionNameRoom, LINUX_TEXT_SCALE);
        expect
          .soft(room.readable, `${list} row ${i} name start readable (${room.name})`)
          .toBeGreaterThanOrEqual(4);
        expect.soft(room.tailClear, `${list} row ${i} name tail clear (${room.name})`).toBe(true);
        expect
          .soft(room.headShort, `${list} row ${i} name start wide enough on Linux (${room.name})`)
          .toBe(0);
        expect
          .soft(room.markGap, `${list} row ${i} mark sits beside the shown actions (${room.name})`)
          .toBeLessThanOrEqual(MARK_GAP_MAX);
      }
    });
  }
}

/** A row's button: a tree item, an agent header's too (#8593). */
const ROW_BUTTON = "[role=treeitem]";

/** A width where the "…" shows beside a row's action (240px and wider, #8026). */
const WIDE = 280;

/**
 * The tree rows of one list (`rows`) that show an inline action besides their
 * "…"; with `moreOnly`, the rows whose one inline action is the "…" (#8147).
 */
function rowsWithActions([rows, moreOnly]: readonly [string, boolean]): number[] {
  const actions = moreOnly
    ? ":scope > .connection-tree__more"
    : ":scope > :is(.connection-tree__connect, .connection-tree__persistent-actions, .connection-tree__favorite-toggle)";
  return Array.from(document.querySelectorAll<HTMLElement>(".connection-tree__item-row"))
    .map((row, i) => ({ row, i }))
    .filter(
      // An agent header is a tree item too (#8593).
      ({ row }) => row.querySelector(`[role=treeitem]:is(${rows})`) && row.querySelector(actions)
    )
    .map(({ i }) => i);
}

for (const entry of SIDEBARS) {
  const { name: list, view, rows: listRows } = entry;
  for (const width of ["min", WIDE] as const) {
    test(`${list}: a row's actions keep one order hovered, focused and selected (${width})`, async ({
      page,
    }) => {
      await boot(
        page,
        "dark",
        view,
        width === "min" ? undefined : width,
        "scenario" in entry ? entry.scenario : undefined
      );
      await showRows(page, entry);
      const rows = await page.evaluate(rowsWithActions, [
        listRows,
        "moreOnly" in entry && entry.moreOnly,
      ] as const);
      expect(rows.length, `${list} has rows with actions`).toBeGreaterThan(0);
      const wrappers = page.locator(".connection-tree__item-row");
      for (const i of rows) {
        const wrapper = wrappers.nth(i);
        const rowButton = wrapper.locator(ROW_BUTTON).first();
        const name = (await rowButton.getAttribute("aria-label")) ?? `row ${i}`;
        // Hovered.
        await wrapper.scrollIntoViewIfNeeded();
        await rowButton.hover();
        await settle(page);
        const hovered: ShownRowAction[] = await page.evaluate(shownRowActions, i);
        // Focused from the keyboard, the pointer away.
        await page.mouse.move(0, 0);
        await rowButton.evaluate((el) => (el as HTMLElement).focus());
        await page.keyboard.press("Shift");
        await settle(page);
        const focused: ShownRowAction[] = await page.evaluate(shownRowActions, i);
        // Selected, neither hovered nor focused: the selection class alone.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await wrapper.evaluate((el) => el.classList.add("ui-row--selected"));
        await settle(page);
        const selected: ShownRowAction[] = await page.evaluate(shownRowActions, i);
        await wrapper.evaluate((el) => el.classList.remove("ui-row--selected"));

        const problems = [
          ...rowActionOrderProblems(name, "hovered", hovered, hovered),
          ...rowActionOrderProblems(name, "focused", focused, hovered),
          ...rowActionOrderProblems(name, "selected", selected, hovered),
        ];
        if (width === WIDE && hovered.length > 0 && hovered.at(-1)?.slot !== "more")
          problems.push(`${name}: the "\u2026" is not last (${hovered.map((a) => a.slot)})`);
        expect.soft(problems, `${list} ${name}`).toEqual([]);
      }
      await page
        .locator("[data-testid=sidebar]")
        .screenshot({ path: join(DIR, `${list}--order--${width}.png`) });
    });
  }
}

/**
 * One action, one glyph (#8266): a saved connection's Connect and an offline
 * agent's Connect draw the same triangle, never the plug.
 */
test("connections and agents: Connect draws one glyph", async ({ page }) => {
  await boot(page, "dark", "connections");
  await page.locator("[data-agent-row]").first().waitFor();
  const glyphs = await page.evaluate(() => {
    const glyph = (el: Element) =>
      [...(el.querySelector("svg")?.classList ?? [])].find(
        (c) => c.startsWith("lucide-") && c !== "lucide-icon"
      ) ?? "";
    const of = (selector: string) => Array.from(document.querySelectorAll(selector), glyph);
    return {
      connections: of(".connection-tree__connect[aria-label^='Connect to ']"),
      agents: of("[data-testid^='agent-connect-']"),
    };
  });
  expect(glyphs.connections.length, "connection rows offer Connect").toBeGreaterThan(0);
  expect(glyphs.agents.length, "an offline agent offers Connect").toBeGreaterThan(0);
  expect(new Set([...glyphs.connections, ...glyphs.agents])).toEqual(new Set(["lucide-play"]));
});

/** Where focus is: the focused row's test id, or `outside` the Remote agents section. */
function focusedInAgents(): string {
  const el = document.activeElement as HTMLElement | null;
  if (!el?.closest("[data-agent-list]")) return `outside:${el?.dataset.testid ?? el?.tagName}`;
  return el.dataset.testid ?? el.tagName;
}

/**
 * #8593: the Remote agents section is one roving tree, as the saved tree is.
 * Its headers are tree items with `aria-expanded`; one Tab crosses the
 * section; Up/Down move across saved connections and agents; Right asks to
 * expand an agent; a failed agent's steps are reached by Tab from its row only.
 */
test("agents: the Remote agents section is one roving tree", async ({ page }) => {
  await boot(page, "dark", "connections", WIDE);
  const lab = page.locator("[data-testid=agent-row-agent-lab]");
  await lab.waitFor();
  const section = page.locator("[data-agent-list]");
  await expect(section).toHaveAttribute("role", "tree");
  await expect(lab).toHaveAttribute("role", "treeitem");
  await expect(lab).toHaveAttribute("aria-expanded", "false");

  // One Tab stop: from the first header, Tab leaves the section.
  await lab.focus();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(focusedInAgents)).toMatch(/^outside:/u);

  // Down walks the headers; the failed agent's steps follow its row only.
  await lab.focus();
  await page.keyboard.press("ArrowDown");
  expect(await page.evaluate(focusedInAgents)).toBe("agent-row-agent-edge");
  await page.keyboard.press("ArrowDown");
  expect(await page.evaluate(focusedInAgents)).toBe("agent-row-agent-down");
  await page.keyboard.press("Tab");
  expect(await page.evaluate(focusedInAgents)).toMatch(/^agent-reason-step-/u);
  await page.keyboard.press("Shift+Tab");
  expect(await page.evaluate(focusedInAgents)).toBe("agent-row-agent-down");
  await page.keyboard.press("Shift+Tab");
  expect(await page.evaluate(focusedInAgents)).toMatch(/^outside:/u);

  // Up from the first header goes into the saved tree.
  await lab.focus();
  await page.keyboard.press("ArrowUp");
  const savedRow = await page.evaluate(
    () => document.activeElement?.closest("[data-connection-tree=saved]") !== null
  );
  expect(savedRow, "Up from the first agent reaches the saved tree").toBe(true);
  await page.keyboard.press("ArrowDown");
  expect(await page.evaluate(focusedInAgents)).toBe("agent-row-agent-lab");

  // Right asks to expand the agent (the harness does not persist the fold).
  await page.evaluate(() => {
    const store = window.__visual.store as unknown as {
      getState(): { toggleRemoteAgent(id: string): void };
      setState(s: object): void;
    };
    const toggled: string[] = [];
    (window as unknown as { __toggled: string[] }).__toggled = toggled;
    store.setState({ toggleRemoteAgent: (id: string) => void toggled.push(id) });
  });
  await page.keyboard.press("ArrowRight");
  expect(
    await page.evaluate(() => (window as unknown as { __toggled: string[] }).__toggled)
  ).toEqual(["agent-lab"]);
  expect(await page.evaluate(focusedInAgents)).toBe("agent-row-agent-lab");
  await settle(page);
  await page
    .locator("[data-testid=sidebar]")
    .screenshot({ path: join(DIR, "agents--tree-keys.png") });
});
