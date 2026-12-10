/**
 * #7270: a background session's row actions (Start, or Attach and Stop) are
 * their own controls beside the tree row's button, never inside it (a button
 * holds no other), so keyboard and screen-reader users reach each one.
 *
 * Two background sessions saved on the lab agent, one stopped and one
 * running, with long names, at 800x600 and the minimum sidebar width. For
 * each row:
 *
 * - no button sits inside another anywhere in the sidebar;
 * - hovered, the actions show left of the star, in the row's flow, and the
 *   name is still cut in its middle (the nameCuts audit) and clear of every
 *   control (the layout audit, as rowActionFocus);
 * - from keyboard focus on the row, Tab reaches each action in turn, with
 *   its focus ring clear of the name.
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
    actions: ["attach", "stop"],
    running: true,
  },
] as const;

const SCENARIO: VisualScenario = {
  populated: true,
  agentDefinitions: {
    [AGENT]: ROWS.map((r) => ({
      id: r.id,
      name: r.name,
      sessionType: "shell",
      config: { shell: "bash" },
      persistent: true,
      folderId: null,
    })),
  },
};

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

async function boot(page: Page, theme: string, width: Width): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(tid("sidebar")).waitFor();
  await page.evaluate(
    ([t, agent, running]) => {
      window.__visual.applyTheme(t);
      // The running shell's session, as the backend reports it once started.
      const key = `${agent}:${running}`;
      (
        window.__visual.store as unknown as { setState(partial: Record<string, unknown>): void }
      ).setState({
        persistentSessions: {
          [key]: { connectionId: key, sessionId: "sess-1", state: "running", attachedTabIds: [] },
        },
      });
    },
    [theme, AGENT, ROWS[1].id] as const
  );
  for (const r of ROWS) await page.locator(tid(`agent-definition-${r.id}`)).waitFor();
  if (width === "min") await sizeSidebarToMin(page);
  await settle(page);
}

/** Buttons inside another button, anywhere in the sidebar. */
function nestedButtons(): string[] {
  return Array.from(document.querySelectorAll("[data-testid=sidebar] button button")).map(
    (b) => b.getAttribute("data-testid") ?? b.getAttribute("aria-label") ?? b.outerHTML
  );
}

/** Where a row's shown actions sit against its star and its name. */
function placement(id: string): {
  actionsRight: number;
  starLeft: number | null;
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

        // Pointer: the actions show in the row's flow, left of the star.
        await row.hover();
        await settle(page);
        const p = await page.evaluate(placement, r.id);
        expect(p.shown, `${r.id}: hovered actions`).toEqual(
          r.actions.map((a) => `persistent-${a}-${r.id}`)
        );
        if (width === "default") {
          expect(p.starLeft, `${r.id}: the star shows`).not.toBeNull();
          expect
            .soft(p.actionsRight, `${r.id}: actions end left of the star`)
            .toBeLessThanOrEqual(p.starLeft! + 0.5);
        } else {
          // A narrow row keeps its name: the star steps back (row menu, palette).
          expect(p.starLeft, `${r.id}: the star steps back`).toBeNull();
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
