/**
 * #7270: a background session's row action (Start, or Attach; #8148) is
 * its own control beside the tree row's button, never inside it (a button
 * holds no other), so keyboard and screen-reader users reach it.
 *
 * #8148: the row follows the shared row: one hover action (Attach when
 * running, Start when stopped), Stop and the rest in the "…", and one state
 * mark after the name (the shared TreeRowMark), no leading dot. At the default
 * width a 20-character name stays whole while hovered.
 *
 * Two background sessions saved on the lab agent, one stopped and one
 * running, with long names, at 800x600 and the minimum sidebar width. For
 * each row:
 *
 * - no button sits inside another anywhere in the sidebar;
 * - hovered, the actions show in the row's flow in the one order of every
 *   tree row (#8115): the star, then the actions, then the "…" (which a
 *   narrow row lets step back with the star), and the name is still cut in
 *   its middle (the nameCuts audit) and clear of every control (the layout
 *   audit, as rowActionFocus);
 * - from keyboard focus on the row, Tab reaches each action in turn, with
 *   its focus ring clear of the name;
 * - hovered, focused and selected, the row shows the same actions in the same
 *   slots, star, actions, "…" (#8115).
 *
 * #8164: at rest, a running session's ∞ is the shared success tone (the green
 * of Services' running dot) and a stopped one's stays muted, in dark and
 * light, so the two read apart without hovering.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts backgroundSessionRow --workers=1`.
 * The shots land in `test-results/screens/background-session-row/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { middleEllipsisProblems } from "./middleEllipsisAudit";
import { rowActionOrderProblems, shownRowActions, type ShownRowAction } from "./sharedRowAudit";
import { sizeSidebarToMin } from "./sidebarSize";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "background-session-row");
const THEMES = ["dark", "high-contrast-dark"];
const AGENT = "agent-lab";

/** Saved background shells on the lab agent, named alike up to their end. */
const ROWS = [
  {
    id: "bg-stopped",
    name: "Nightly build shell on the Frankfurt datacenter runner",
    actions: ["start"],
  },
  {
    id: "bg-running",
    name: "Nightly build shell on the Frankfurt datacenter replica",
    actions: ["attach"],
    running: true,
  },
] as const;

/** A running background shell with a 20-character name (#8148). */
const SHORT = { id: "bg-short", name: "Nightly build runner" } as const;

/** The rows whose sessions run, as the backend reports them once started. */
const RUNNING_IDS = ROWS.filter((r) => "running" in r && r.running).map((r) => r.id);

/** A scenario with these background shells saved on the lab agent. */
function scenarioOf(rows: readonly { id: string; name: string }[]): VisualScenario {
  return {
    populated: true,
    agentDefinitions: {
      [AGENT]: rows.map((r) => ({
        id: r.id,
        name: r.name,
        sessionType: "shell",
        config: { shell: "bash" },
        persistent: true,
        folderId: null,
      })),
    },
  };
}

const SCENARIO = scenarioOf(ROWS);

/** The default sidebar width, and the minimum the resize handle allows. */
const WIDTHS = ["default", "min"] as const;
type Width = (typeof WIDTHS)[number];

const tid = (id: string) => `[data-testid="${id}"]`;

test.use({ viewport: { width: 800, height: 600 } });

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
  width: Width,
  scenario: VisualScenario = SCENARIO,
  running: readonly string[] = RUNNING_IDS
): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(tid("sidebar")).waitFor();
  await page.evaluate(
    ([t, agent, running]) => {
      window.__visual.applyTheme(t);
      // The running shells' sessions, as the backend reports them once started.
      const sessions: Record<string, unknown> = {};
      for (const id of running) {
        const key = `${agent}:${id}`;
        sessions[key] = {
          connectionId: key,
          sessionId: `sess-${id}`,
          state: "running",
          attachedTabIds: [],
        };
      }
      (
        window.__visual.store as unknown as { setState(partial: Record<string, unknown>): void }
      ).setState({ persistentSessions: sessions });
    },
    [theme, AGENT, running] as const
  );
  for (const id of running) await page.locator(tid(`agent-definition-${id}`)).waitFor();
  if (width === "min") await sizeSidebarToMin(page);
  await settle(page);
}

/** Buttons inside another button, anywhere in the sidebar. */
function nestedButtons(): string[] {
  return Array.from(document.querySelectorAll("[data-testid=sidebar] button button")).map(
    (b) => b.getAttribute("data-testid") ?? b.getAttribute("aria-label") ?? b.outerHTML
  );
}

/** A row's marks: how many, whether each follows the name, any leading dot. */
function marks(id: string): {
  count: number;
  afterName: boolean;
  dots: number;
  runState: string | null;
  nameText: string;
} {
  const row = document.querySelector<HTMLElement>(`[data-testid="agent-definition-${id}"]`)!;
  const label = row.querySelector<HTMLElement>(".connection-tree__label")!;
  const all = Array.from(row.querySelectorAll<HTMLElement>(".tree-row-mark"));
  return {
    count: all.length,
    afterName: all.every(
      (m) => (label.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    ),
    dots: row.querySelectorAll(".status-dot").length,
    runState: all[0]?.dataset.runState ?? null,
    nameText: label.textContent ?? "",
  };
}

/** Where a row's shown actions sit against its star and its name. */
function placement(id: string): {
  actionsRight: number;
  starLeft: number | null;
  starRight: number | null;
  moreLeft: number | null;
  labelRight: number;
  actionsLeft: number;
  shown: string[];
} {
  const row = document.querySelector<HTMLElement>(`[data-testid="agent-definition-${id}"]`)!;
  const wrap = row.parentElement!;
  const actions = wrap.querySelector<HTMLElement>(":scope > .connection-tree__persistent-actions")!;
  const star = document.querySelector<HTMLElement>(
    `[data-testid="agent-definition-favorite-${id}"]`
  );
  const label = row.querySelector<HTMLElement>(".connection-tree__label")!;
  const more = wrap.querySelector<HTMLElement>(":scope > .connection-tree__more");
  const moreBox = more?.getBoundingClientRect();
  const moreShown =
    more && moreBox && moreBox.width > 0 && getComputedStyle(more).display !== "none";
  const ab = actions.getBoundingClientRect();
  const shown = Array.from(actions.querySelectorAll<HTMLElement>("button"))
    .filter((b) => b.getBoundingClientRect().width > 0)
    .map((b) => b.dataset.testid ?? "");
  const starBox = star && star.getBoundingClientRect().width > 0 ? star : null;
  // The star's own buttons, not its wrapper, mark where it starts.
  const starLeft = starBox
    ? Math.min(
        ...Array.from(starBox.querySelectorAll("button")).map((b) => b.getBoundingClientRect().left)
      )
    : null;
  return {
    actionsLeft: ab.left,
    actionsRight: Math.max(
      ...Array.from(actions.querySelectorAll("button")).map((b) => b.getBoundingClientRect().right)
    ),
    starLeft,
    starRight: starBox
      ? Math.max(
          ...Array.from(starBox.querySelectorAll("button")).map(
            (b) => b.getBoundingClientRect().right
          )
        )
      : null,
    moreLeft: moreShown ? moreBox.left : null,
    labelRight: label.getBoundingClientRect().right,
    shown,
  };
}

async function audit(page: Page, what: string): Promise<void> {
  expect.soft(await page.evaluate(nestedButtons), `${what}: no button inside a button`).toEqual([]);
  expect
    .soft(await page.evaluate(middleEllipsisProblems), `${what}: names are cut in their middle`)
    .toEqual([]);
  expect
    .soft(
      await page.evaluate(auditLayout, {
        root: "[data-testid=sidebar]",
        styledClasses: STYLED_CLASSES,
      }),
      `${what}: layout`
    )
    .toEqual([]);
}

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    test(`a background session's actions sit beside its row button (${width} width, ${theme})`, async ({
      page,
    }) => {
      await boot(page, theme, width);
      await audit(page, "at rest");

      for (const r of ROWS) {
        const row = page.locator(tid(`agent-definition-${r.id}`));
        await row.scrollIntoViewIfNeeded();

        // Pointer: the actions show in the row's flow, after the star (#8115).
        await row.hover();
        await settle(page);
        const p = await page.evaluate(placement, r.id);
        expect(p.shown, `${r.id}: hovered actions`).toEqual(
          r.actions.map((a) => `persistent-${a}-${r.id}`)
        );
        // One mark, after the name, and no leading dot (#8148).
        const m = await page.evaluate(marks, r.id);
        expect(m.count, `${r.id}: one mark`).toBe(1);
        expect(m.afterName, `${r.id}: the mark follows the name`).toBe(true);
        expect(m.dots, `${r.id}: no leading status dot`).toBe(0);
        expect(m.runState, `${r.id}: the mark's run state`).toBe(
          "running" in r && r.running ? "running" : "stopped"
        );

        if (width === "default") {
          expect(p.starLeft, `${r.id}: the star shows`).not.toBeNull();
          expect
            .soft(p.starRight!, `${r.id}: the star ends left of the actions`)
            .toBeLessThanOrEqual(p.actionsLeft + 0.5);
          // The "…" stays, last (#8115).
          expect(p.moreLeft, `${r.id}: the \u2026 shows`).not.toBeNull();
          expect
            .soft(p.actionsRight, `${r.id}: actions end left of the \u2026`)
            .toBeLessThanOrEqual(p.moreLeft! + 0.5);
        } else {
          // A narrow row keeps its name: the star and the "…" step back (row
          // menu, palette, Shift+F10).
          expect(p.starLeft, `${r.id}: the star steps back`).toBeNull();
          expect(p.moreLeft, `${r.id}: the \u2026 steps back`).toBeNull();
        }
        expect
          .soft(p.labelRight, `${r.id}: the name ends before the actions`)
          .toBeLessThanOrEqual(p.actionsLeft + 0.5);
        await audit(page, `${r.id} hovered`);
        await page
          .locator(tid("sidebar"))
          .screenshot({ path: join(DIR, `${r.id}--hover--${width}--${theme}.png`) });

        // Keyboard: from the focused row, Tab reaches each action in turn.
        await page.mouse.move(0, 0);
        await row.evaluate((el) => (el as HTMLElement).focus());
        for (const action of r.actions) {
          await page.keyboard.press("Tab");
          await settle(page);
          const focused = await page.evaluate(
            () => (document.activeElement as HTMLElement | null)?.dataset.testid ?? null
          );
          expect(focused, `${r.id}: Tab reaches ${action}`).toBe(`persistent-${action}-${r.id}`);
          await audit(page, `${r.id} ${action} focused`);
          await page
            .locator(tid("sidebar"))
            .screenshot({ path: join(DIR, `${r.id}--focus-${action}--${width}--${theme}.png`) });
        }
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      }
    });
  }
}

/** The index of a definition row's wrapper among the tree row wrappers. */
function wrapperIndex(id: string): number {
  const wrap = document.querySelector(`[data-testid="agent-definition-${id}"]`)?.parentElement;
  return Array.from(document.querySelectorAll(".connection-tree__item-row")).indexOf(wrap!);
}

for (const width of WIDTHS) {
  test(`a background session's actions keep one order hovered, focused and selected (${width} width)`, async ({
    page,
  }) => {
    await boot(page, "dark", width);
    for (const r of ROWS) {
      const row = page.locator(tid(`agent-definition-${r.id}`));
      await row.scrollIntoViewIfNeeded();
      const index = await page.evaluate(wrapperIndex, r.id);
      await row.hover();
      await settle(page);
      const hovered: ShownRowAction[] = await page.evaluate(shownRowActions, index);
      await page.mouse.move(0, 0);
      await row.evaluate((el) => (el as HTMLElement).focus());
      await page.keyboard.press("Shift");
      await settle(page);
      const focused: ShownRowAction[] = await page.evaluate(shownRowActions, index);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await row.evaluate((el) => el.parentElement!.classList.add("ui-row--selected"));
      await settle(page);
      const selected: ShownRowAction[] = await page.evaluate(shownRowActions, index);
      await page
        .locator(tid("sidebar"))
        .screenshot({ path: join(DIR, `${r.id}--selected--${width}.png`) });
      await row.evaluate((el) => el.parentElement!.classList.remove("ui-row--selected"));
      expect
        .soft(
          [
            ...rowActionOrderProblems(r.id, "hovered", hovered, hovered),
            ...rowActionOrderProblems(r.id, "focused", focused, hovered),
            ...rowActionOrderProblems(r.id, "selected", selected, hovered),
          ],
          r.id
        )
        .toEqual([]);
      expect(
        hovered.map((a) => a.slot),
        `${r.id}: hovered slots`
      ).toEqual(width === "default" ? ["star", "action", "more"] : ["action"]);
    }
  });
}

// #8148: with one hover action, a 20-character name stays whole while the row
// is hovered at the default width, and its one mark still follows it.
test("a 20-character background session name stays whole while hovered (default width)", async ({
  page,
}) => {
  await boot(page, "dark", "default", scenarioOf([SHORT]), [SHORT.id]);
  const row = page.locator(tid(`agent-definition-${SHORT.id}`));
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await settle(page);
  const p = await page.evaluate(placement, SHORT.id);
  expect(p.shown).toEqual([`persistent-attach-${SHORT.id}`]);
  const m = await page.evaluate(marks, SHORT.id);
  expect(m.nameText, "the name stays whole").toBe(SHORT.name);
  expect(m.count, "one mark").toBe(1);
  await audit(page, "short name hovered");
  await page
    .locator(tid("sidebar"))
    .screenshot({ path: join(DIR, `${SHORT.id}--hover--default.png`) });
});

/** The colour of a row's mark at rest, its tone class, and the success token's colour. */
function markTone(id: string): { color: string; tone: string | null; success: string } {
  const mark = document.querySelector<HTMLElement>(
    `[data-testid="agent-definition-${id}"] .tree-row-mark`
  )!;
  // The token resolved the way the browser paints it, to compare like with like.
  const probe = document.createElement("span");
  probe.style.color = "var(--color-success)";
  document.body.appendChild(probe);
  const success = getComputedStyle(probe).color;
  probe.remove();
  const tone = Array.from(mark.classList).find((c) => c.startsWith("tree-row-mark--")) ?? null;
  return { color: getComputedStyle(mark).color, tone, success };
}

// #8164: running and stopped read apart at rest by colour, not brightness alone.
for (const theme of ["dark", "light"]) {
  test(`a running background session's mark is the success tone, a stopped one muted (${theme})`, async ({
    page,
  }) => {
    await boot(page, theme, "default");
    await page.mouse.move(0, 0);
    await settle(page);
    await page.locator(tid("sidebar")).screenshot({ path: join(DIR, `marks--rest--${theme}.png`) });
    const running = await page.evaluate(markTone, "bg-running");
    const stopped = await page.evaluate(markTone, "bg-stopped");
    expect(running.tone, "running: the success tone").toBe("tree-row-mark--success");
    expect(running.color, "running: painted with --color-success").toBe(running.success);
    expect(stopped.tone, "stopped: muted").toBe("tree-row-mark--muted");
    expect(stopped.color, "stopped: not the success colour").not.toBe(running.success);
    expect(running.color, "the two marks differ in colour").not.toBe(stopped.color);
  });
}
