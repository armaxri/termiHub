/**
 * #6840: the Connections filter matches folder names, says how many rows
 * matched and highlights why each row matched. Captured at the minimum
 * sidebar width, where long names are cut in their middle:
 *
 * - `folder-match.png`: "work" matches the Work folder, which shows with all
 *   of its contents, its subfolder included.
 * - `name-match.png`: "frankfurt" is painted inside a long, cut name, and the
 *   cut still loses the name's middle, never its end (the shared audit). A
 *   match the usual cut would hide moves the cut to the match's word
 *   (#6847), `Production…Frankfurt datacenter`, so the matched word is on
 *   screen. Taken a little over the minimum width, where that tail leaves
 *   the head room for its "…" (#6471); where it does not, the usual cut stays.
 * - `host-match.png`: a match on the host shows the host under the name.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts
 * connectionFilter --workers=1`. The shots land in
 * `test-results/screens/connection-filter/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { MIN_HEAD_READ_CHARS } from "../../app/src/utils/middleTruncation";
import { middleEllipsisProblems } from "./middleEllipsisAudit";
import { setSidebarWidth, sidebarMinWidth } from "./sidebarSize";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "connection-filter");

/**
 * Spare pixels over the room a match tail needs (#6847): enough to absorb
 * rounding, never enough to make the name fit uncut.
 */
const MATCH_TAIL_MARGIN = 6;

test.use({ viewport: { width: 800, height: 600 } });

/** Two frames and a short pause: ResizeObservers and the cut heads have run. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await page.waitForTimeout(200);
}

const SCENARIO: VisualScenario = {
  extraConnections: [
    {
      id: "Work/Dev/Runner",
      name: "CI runner",
      folderId: "Work/Dev",
      config: { type: "local", config: {} },
    },
    {
      id: "Frankfurt jump host",
      name: "Frankfurt jump host",
      folderId: null,
      config: { type: "ssh", config: { host: "jump.fra.example.net", username: "ops" } },
    },
  ],
};

/** Set the sidebar `extra` pixels wider than its minimum width (#6908 helper). */
async function sidebarAtMinimum(page: Page, extra = 0): Promise<void> {
  await setSidebarWidth(page, (await sidebarMinWidth(page)) + extra);
  await settle(page);
}

/** Boot the app on the Connections sidebar, `extra` pixels over its minimum width. */
async function boot(page: Page, extra = 0): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== "connections" || state.sidebarCollapsed)
      state.setSidebarView("connections");
  });
  await sidebarAtMinimum(page, extra);
}

async function filter(page: Page, query: string): Promise<void> {
  await page.getByTestId("connection-filter-input").fill(query);
  await settle(page);
}

/**
 * The highlighted text drawn on screen in the label of `testId`'s row: the
 * part of each match range that lies before its head's "…" (or in its tail).
 */
function visibleMatchText(testId: string): string {
  const row = document.querySelector(`[data-testid="${CSS.escape(testId)}"]`);
  const registry = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> }).highlights;
  const highlight = registry?.get("tree-filter-match");
  if (!row || !highlight) return "";
  let shown = "";
  for (const range of highlight) {
    const holder = range.startContainer.parentElement;
    if (!holder || !row.contains(holder)) continue;
    const box = holder.getBoundingClientRect();
    // A cut head draws its "…" over its last ~8px: count what lies before it.
    const clipped = holder.scrollWidth > holder.clientWidth;
    const room = clipped ? box.right - 8 : box.right;
    const node = range.startContainer;
    const probe = document.createRange();
    for (let i = range.startOffset; i < range.endOffset; i++) {
      probe.setStart(node, i);
      probe.setEnd(node, i + 1);
      if (probe.getBoundingClientRect().right <= room + 0.5) shown += node.textContent![i];
    }
  }
  return shown;
}

/**
 * How many pixels the label of `testId`'s row lacks to draw `tail` after the
 * narrowest head the cut allows (#6471, #6861): its first `headChars`
 * characters and "…", as `minCutHead` in app/src/utils/middleTruncation.ts. It is
 * measured in the label's own font: the room a match tail needs depends on the
 * platform's text metrics, so it is read from the page rather than guessed.
 * Negative when it already fits.
 */
function matchTailShortfall([testId, tail, headChars]: [string, string, number]): number {
  const row = document.querySelector(`[data-testid="${CSS.escape(testId)}"]`);
  const head = row?.querySelector<HTMLElement>(".ui-truncate__head");
  const label = head?.parentElement;
  if (!head || !label) return Number.NaN;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return Number.NaN;
  context.font = getComputedStyle(head).font;
  // Mirrors minCutHead (it cannot be imported into the page).
  const start = Array.from(label.textContent ?? "")
    .slice(0, headChars)
    .join("")
    .trimEnd();
  const needed = context.measureText(`${start}…`).width + context.measureText(tail).width;
  // The cut measures its label without the slot a shown action takes (#8135).
  const reserve =
    parseFloat(getComputedStyle(label).getPropertyValue("--ui-truncate-hover-reserve")) || 0;
  return needed - (label.clientWidth - reserve);
}

/** The text of every range in the filter's match highlight. */
function highlightedText(): string[] {
  const registry = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> }).highlights;
  const highlight = registry?.get("tree-filter-match");
  return highlight ? Array.from(highlight, (r) => r.toString()) : [];
}

test("a folder name match shows the folder with all its contents", async ({ page }) => {
  await boot(page);
  await filter(page, "work");

  await expect(page.getByTestId("folder-toggle-Work")).toBeVisible();
  await expect(page.getByTestId("folder-toggle-Work/Dev")).toBeVisible();
  await expect(page.getByTestId("connection-item-Work/Dev/Runner")).toBeVisible();
  await expect(page.getByTestId("connection-item-Work/Build Box")).toBeVisible();
  await expect(page.getByTestId("connection-item-Scratch")).toHaveCount(0);
  await expect(page.getByTestId("connection-filter-count")).toHaveText("1 match");
  await expect(page.getByTestId("connections-filter-empty")).toHaveCount(0);
  expect(await page.evaluate(highlightedText)).toEqual(["Work"]);
  await page.getByTestId("sidebar").screenshot({ path: join(DIR, "folder-match.png") });
});

test("a match inside a cut name is highlighted and the cut keeps its end", async ({ page }) => {
  const longId = "connection-item-Work/Production database replica in the Frankfurt datacenter";
  // A little over the minimum width: the long name is still cut, and its
  // match tail leaves the head room for its first characters and "…"
  // (#6471, #6861).
  // The room is measured in the page, so it holds whatever the platform's
  // text metrics.
  await boot(page);
  await filter(page, "frankfurt");
  // Measured again once wider: a wider row shows the star too, and the slot
  // the name keeps for its actions grows with it (#8135).
  let extra = 0;
  for (let step = 0; step < 3; step++) {
    const shortfall = await page.evaluate(matchTailShortfall, [
      longId,
      "Frankfurt datacenter",
      MIN_HEAD_READ_CHARS,
    ] as [string, string, number]);
    expect(shortfall).not.toBeNaN();
    if (step > 0 && shortfall <= 0) break;
    extra += Math.max(0, Math.ceil(shortfall)) + (step === 0 ? MATCH_TAIL_MARGIN : 0);
    await sidebarAtMinimum(page, extra);
  }

  // Two saved connections and the harness's "Edge gateway in the Frankfurt
  // datacenter rack" agent: one count for the one filter.
  await expect(page.getByTestId("connection-filter-count")).toHaveText("3 matches");
  const painted = await page.evaluate(highlightedText);
  expect(painted.join("|").toLowerCase()).toContain("frankfurt");
  // The highlight leaves the label's DOM alone: the cut is graded as usual.
  expect.soft(await page.evaluate(middleEllipsisProblems)).toEqual([]);
  const longName = page.getByTestId(longId);
  await expect(longName.locator(".ui-truncate__tail")).toBeVisible();
  await expect(longName.locator("mark")).toHaveCount(0);
  // #6847: the usual cut, `Production…datacenter`, hid the match; the cut
  // moves to the matched word, so every row shows why it matched.
  await expect(longName.locator(".ui-truncate__tail")).toHaveText("Frankfurt datacenter");
  for (const id of [longId, "connection-item-Frankfurt jump host"]) {
    expect((await page.evaluate(visibleMatchText, id)).toLowerCase()).toBe("frankfurt");
  }
  await page.getByTestId("sidebar").screenshot({ path: join(DIR, "name-match.png") });

  // At the minimum width the match tail may leave the head no room for its
  // "…": the name then keeps its usual cut, never a bare stub (#6471).
  await sidebarAtMinimum(page);
  await expect(longName.locator(".ui-truncate__tail")).toBeVisible();
  await expect.poll(() => page.evaluate(middleEllipsisProblems)).toEqual([]);
});

test("a host match shows the host under the name", async ({ page }) => {
  await boot(page);
  await filter(page, "example.net");

  const subline = page.getByTestId("connection-host-match-Frankfurt jump host");
  await expect(subline).toHaveText("jump.fra.example.net");
  await expect(subline.locator("mark")).toHaveText("example.net");
  await expect(page.getByTestId("connection-filter-count")).toHaveText("1 match");
  await page.getByTestId("sidebar").screenshot({ path: join(DIR, "host-match.png") });
});
