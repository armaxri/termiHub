/**
 * #8175: a search that matches nothing looks the same in every sidebar view.
 * The one no-results block (`SidebarNoResults`, rendered by `SidebarSearch`)
 * sits right under the search, at one inset, and reads
 * `No <things> match “<query>”.` with **Clear search**. The field's text is
 * not cut by a count (the count is empty at zero), a long query stays on one
 * line cut in its middle, and every section the search filters to zero is
 * hidden; the sections it does not search stay. Checked in all seven views at
 * 800x600 with the sidebar at its minimum width and at 1280x800, dark and
 * light (docs/design-system.md, "Empty and no results"). The File browser's
 * search is the same one (#8572): it reads "Search files" and its no-results
 * block sits where the Connections one does.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts
 * sidebarNoResults --workers=1`. The shots land in
 * `test-results/screens/sidebar-no-results/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { LISTING_NAMES, listingIn } from "./harness/fileListing";
import type { VisualScenario } from "./harness/mockBackend";
import { RECENT_SESSIONS } from "./harness/recentSessions";
import type { VisualHandle } from "./harness/visualHandle";
import { sizeSidebarToMin } from "./sidebarSize";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "sidebar-no-results");

/** Every view lists something, so every view shows its search. */
const SCENARIO: VisualScenario = {
  installedPlugins: true,
  answers: { get_session_history: RECENT_SESSIONS },
};

const NO_MATCH = "zzqxnomatch";
/** An id-like query too long for the min sidebar: cut in its middle. */
const LONG_QUERY = "zzqx-build-server-frankfurt-0d8db725";

/** Each view, what it lists, and the section headers that stay while nothing matches. */
const VIEWS: { view: string; things: string; staying: string[] }[] = [
  { view: "connections", things: "connections", staying: [] },
  { view: "recent-sessions", things: "sessions", staying: [] },
  { view: "workspaces", things: "workspaces", staying: [] },
  { view: "automations", things: "automations", staying: ["Schedules", "History"] },
  { view: "services", things: "services", staying: [] },
  { view: "network-tools", things: "network tools", staying: [] },
  { view: "plugins", things: "plugins", staying: [] },
];

/** Two frames and a short pause: ResizeObservers have run. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await page.waitForTimeout(200);
}

async function showView(page: Page, view: string): Promise<void> {
  await page.evaluate((v) => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== v || state.sidebarCollapsed) state.setSidebarView(v);
  }, view);
  await page.locator("[data-testid=sidebar] .sidebar-search input").first().waitFor();
  await settle(page);
}

async function search(page: Page, query: string): Promise<void> {
  await page.locator("[data-testid=sidebar] .sidebar-search input").first().fill(query);
  await settle(page);
}

/** What the guard reads from a view searched to nothing. */
interface Reading {
  /** The block follows the search row directly. */
  underSearch: boolean;
  /** Gap from the search row's bottom to the block's top. */
  gap: number;
  /** Left edge of the message. */
  textLeft: number;
  title: string;
  clear: string;
  /** The field's text overflows the field. */
  fieldCut: boolean;
  /** The field's width. */
  fieldWidth: number;
  count: string;
  /** The quoted query: whether its head is cut, whether it overflows the block. */
  queryCut: boolean;
  queryOverflows: boolean;
  /** The query's last characters as shown (the always-visible tail). */
  queryTail: string;
  /** Visible section header titles. */
  sections: string[];
}

async function read(page: Page): Promise<Reading | null> {
  return page.evaluate(() => {
    const sidebar = document.querySelector<HTMLElement>("[data-testid=sidebar]")!;
    const row = sidebar.querySelector<HTMLElement>(".sidebar-search");
    const block = sidebar.querySelector<HTMLElement>(".sidebar-no-results");
    if (!row || !block) return null;
    const input = row.querySelector<HTMLInputElement>("input")!;
    const title = block.querySelector<HTMLElement>(".ui-empty__title")!;
    const query = block.querySelector<HTMLElement>(".sidebar-no-results__query")!;
    const head = query.querySelector<HTMLElement>(".ui-truncate__head");
    const tail = query.querySelector<HTMLElement>(".ui-truncate__tail");
    const range = document.createRange();
    range.selectNodeContents(title);
    const textLeft = range.getBoundingClientRect().left;
    const blockBox = block.getBoundingClientRect();
    const queryBox = query.getBoundingClientRect();
    return {
      underSearch: row.nextElementSibling === block,
      gap: Math.round(blockBox.top - row.getBoundingClientRect().bottom),
      textLeft: Math.round(textLeft),
      title: (title.textContent ?? "").trim(),
      clear: (block.querySelector("button")?.textContent ?? "").trim(),
      fieldCut: input.scrollWidth > input.clientWidth + 1,
      fieldWidth: Math.round(input.getBoundingClientRect().width),
      count: (row.querySelector(".sidebar-search__count")?.textContent ?? "").trim(),
      queryCut: head ? head.scrollWidth > head.clientWidth + 1 : false,
      queryOverflows: queryBox.right > blockBox.right + 0.5,
      queryTail: tail?.textContent ?? "",
      sections: Array.from(sidebar.querySelectorAll<HTMLElement>(".sidebar-section-header"))
        .filter((h) => h.getBoundingClientRect().height > 0)
        .map((h) =>
          (h.querySelector(".sidebar-section-header__text")?.textContent ?? "")
            .replace(/\s*\(\d+\)$/, "")
            .trim()
        ),
    };
  });
}

for (const [width, height] of [
  [800, 600],
  [1280, 800],
] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`every view shows the one no-results state under its search (${width}x${height}, ${theme})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((s) => {
        window.__VISUAL_SCENARIO__ = s;
      }, SCENARIO);
      await page.goto("/tests/visual/harness/index.html");
      await page.waitForFunction(() => window.__visual !== undefined);
      await page.locator("[data-testid=sidebar]").waitFor();
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      if (width === 800) await sizeSidebarToMin(page);

      const problems: string[] = [];
      const places = new Map<string, string[]>();
      const fields = new Set<number>();
      for (const { view, things, staying } of VIEWS) {
        await showView(page, view);
        await search(page, NO_MATCH);
        await page
          .locator("[data-testid=sidebar]")
          .screenshot({ path: join(DIR, `${view}-${width}-${theme}.png`) });
        const r = await read(page);
        if (!r) {
          problems.push(`${view}: no no-results block`);
          continue;
        }
        if (!r.underSearch) problems.push(`${view}: the block does not follow the search`);
        const place = `gap ${r.gap}, text at x=${r.textLeft}`;
        places.set(place, [...(places.get(place) ?? []), view]);
        fields.add(r.fieldWidth);
        if (r.title !== `No ${things} match “${NO_MATCH}”.`)
          problems.push(`${view}: reads "${r.title}"`);
        if (r.clear !== "Clear search") problems.push(`${view}: its button reads "${r.clear}"`);
        if (r.fieldCut) problems.push(`${view}: the field's text is cut`);
        if (r.count !== "") problems.push(`${view}: a count "${r.count}" beside the field`);
        if (r.queryCut || r.queryOverflows) problems.push(`${view}: the short query is cut`);
        if (JSON.stringify(r.sections) !== JSON.stringify(staying))
          problems.push(
            `${view}: sections ${JSON.stringify(r.sections)}, want ${JSON.stringify(staying)}`
          );

        // A query too long for the line: one line, cut in its middle, its end kept.
        await search(page, LONG_QUERY);
        const long = await read(page);
        if (width === 800 && view === "connections")
          await page
            .locator("[data-testid=sidebar]")
            .screenshot({ path: join(DIR, `${view}-${width}-${theme}-long.png`) });
        if (!long) problems.push(`${view}: no block for the long query`);
        else {
          if (long.queryOverflows) problems.push(`${view}: the long query runs past the block`);
          if (!LONG_QUERY.endsWith(long.queryTail) || long.queryTail === "")
            problems.push(`${view}: the long query keeps no end ("${long.queryTail}")`);
        }

        // Clear search brings the list back.
        await page.locator("[data-testid=sidebar] .sidebar-no-results button").click();
        await settle(page);
        if ((await page.locator("[data-testid=sidebar] .sidebar-no-results").count()) !== 0)
          problems.push(`${view}: Clear search leaves the block`);
        await expect(page.locator("[data-testid=sidebar] .sidebar-search input")).toHaveValue("");
      }
      if (places.size > 1)
        problems.push(`the block sits in different places: ${JSON.stringify([...places])}`);
      if (fields.size > 1) problems.push(`the fields differ in width: ${[...fields].join(", ")}`);
      expect(problems).toEqual([]);
    });
  }
}

/** A host the Connections list has not saved (#8467). */
const HOST_QUERY = "ops@newhost.example";
/** A host too long for the min sidebar: its button must stay inside it. */
const LONG_HOST = "ops@build-server-frankfurt-0d8db725.example.com";

/** The no-results buttons' words, and whether any runs past the sidebar. */
async function readButtons(page: Page): Promise<{ labels: string[]; overflow: string[] }> {
  return page.evaluate(() => {
    const sidebar = document.querySelector<HTMLElement>("[data-testid=sidebar]")!;
    const right = sidebar.getBoundingClientRect().right;
    const buttons = Array.from(sidebar.querySelectorAll<HTMLElement>(".sidebar-no-results button"));
    return {
      labels: buttons.map((b) => (b.textContent ?? "").trim()),
      overflow: buttons
        .filter(
          (b) => b.getBoundingClientRect().right > right + 0.5 || b.scrollWidth > b.clientWidth + 1
        )
        .map((b) => (b.textContent ?? "").trim()),
    };
  });
}

/** How the "Connect to <host>" button cuts its host (#9022, #9067, #9897). */
async function readConnectCut(page: Page): Promise<{
  middle: boolean;
  tail: string;
  headClipped: boolean;
  headChars: number;
  /** The button's label is drawn past the button's own box. */
  labelClipped: boolean;
}> {
  return page.evaluate(() => {
    const button = document.querySelector<HTMLElement>(
      "[data-testid=connections-filter-empty-connect]"
    )!;
    const cut = button.querySelector<HTMLElement>(".ui-truncate--middle");
    const head = cut?.querySelector<HTMLElement>(".ui-truncate__head");
    const tail = cut?.querySelector<HTMLElement>(".ui-truncate__tail");
    // How many of the head's characters are drawn before its "…" (#9067).
    let headChars = 0;
    const node = head?.firstChild;
    if (head && node && node.nodeType === Node.TEXT_NODE) {
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.font = getComputedStyle(head).font;
      // The head draws its "…" at its right edge; what fits before it shows.
      const right = head.getBoundingClientRect().right - ctx.measureText("…").width;
      const range = document.createRange();
      const text = node.textContent ?? "";
      for (let i = 1; i <= text.length; i++) {
        range.setStart(node, 0);
        range.setEnd(node, i);
        if (range.getBoundingClientRect().right > right + 0.5) break;
        headChars = i;
      }
    }
    // The tail (or the whole label) must end inside the button's padding box.
    const box = button.getBoundingClientRect();
    const label = button.querySelector<HTMLElement>(".host-query-actions__label");
    const end = (tail ?? label)?.getBoundingClientRect().right ?? 0;
    return {
      middle: cut !== null && cut.hasAttribute("data-full-text-tooltip"),
      tail: tail?.textContent ?? "",
      headClipped: head ? head.scrollWidth > head.clientWidth : false,
      headChars,
      labelClipped: end > box.right - parseFloat(getComputedStyle(button).paddingRight) + 0.5,
    };
  });
}

for (const [width, height] of [
  [800, 600],
  [1280, 800],
] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`a Connections search for an unsaved host offers connect and save (${width}x${height}, ${theme})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((s) => {
        window.__VISUAL_SCENARIO__ = s;
      }, SCENARIO);
      await page.goto("/tests/visual/harness/index.html");
      await page.waitForFunction(() => window.__visual !== undefined);
      await page.locator("[data-testid=sidebar]").waitFor();
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      if (width === 800) await sizeSidebarToMin(page);
      await showView(page, "connections");

      await search(page, HOST_QUERY);
      await page
        .locator("[data-testid=sidebar]")
        .screenshot({ path: join(DIR, `connections-host-${width}-${theme}.png`) });
      const r = await readButtons(page);
      expect(r.labels).toEqual([
        `Connect to ${HOST_QUERY}`,
        "Save as new connection…",
        "Clear search",
      ]);
      expect(r.overflow).toEqual([]);
      // A host only a little too long for the button keeps its user and its
      // end, and draws a "…" where it is cut (#9897: `Connect to newhost.exam`).
      const shortCut = await readConnectCut(page);
      expect(shortCut.labelClipped, "the label runs past the button").toBe(false);
      // At the minimum width it is cut, with its full text in the tooltip.
      if (width === 800) expect(shortCut.middle && shortCut.headClipped).toBe(true);
      if (shortCut.middle && shortCut.headClipped) {
        expect(shortCut.headChars).toBeGreaterThanOrEqual(4);
        expect(HOST_QUERY.endsWith(shortCut.tail) && shortCut.tail !== "").toBe(true);
      }

      await search(page, LONG_HOST);
      if (width === 800)
        await page
          .locator("[data-testid=sidebar]")
          .screenshot({ path: join(DIR, `connections-host-${width}-${theme}-long.png`) });
      expect((await readButtons(page)).overflow).toEqual([]);
      // The button cuts the host in its middle, as the message above does, so
      // its domain stays in view (#9022), never at its end.
      const connectCut = await readConnectCut(page);
      expect(connectCut.labelClipped, "the label runs past the button").toBe(false);
      expect(connectCut.middle).toBe(true);
      expect(connectCut.tail.length).toBeGreaterThan(0);
      expect(LONG_HOST.endsWith(connectCut.tail)).toBe(true);
      // The tail starts at a dot of the host, never inside a label.
      expect(LONG_HOST.slice(0, LONG_HOST.length - connectCut.tail.length).endsWith(".")).toBe(
        true
      );
      if (width === 800) {
        expect(connectCut.headClipped).toBe(true);
        // A readable head, never a one-character stub (`o…example.com`, #9067).
        expect(connectCut.headChars).toBeGreaterThanOrEqual(4);
      }

      // A search that is not a host keeps the plain state.
      await search(page, NO_MATCH);
      expect((await readButtons(page)).labels).toEqual(["Clear search"]);
    });
  }
}

/** A live local terminal gives the File browser a listing to search (#8572). */
const FILES_SCENARIO: VisualScenario = {
  ...SCENARIO,
  terminal: true,
  fileListing: true,
  answers: { ...SCENARIO.answers, local_list_dir: listingIn("/home/visual") },
};

for (const [width, height] of [
  [800, 600],
  [1280, 800],
] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`the File browser search is the one sidebar search (${width}x${height}, ${theme})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((s) => {
        window.__VISUAL_SCENARIO__ = s;
      }, FILES_SCENARIO);
      await page.goto("/tests/visual/harness/index.html");
      await page.waitForFunction(() => window.__visual !== undefined);
      await page.locator("[data-testid=sidebar]").waitFor();
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      if (width === 800) await sizeSidebarToMin(page);

      // Where the Connections block sits, to compare with.
      await showView(page, "connections");
      await search(page, NO_MATCH);
      const reference = await read(page);
      expect(reference, "the Connections block").not.toBeNull();
      await page.locator("[data-testid=sidebar] .sidebar-no-results button").click();

      await page.evaluate(() =>
        (
          window.__visual.store.getState() as unknown as {
            addTab(...args: unknown[]): void;
          }
        ).addTab("Shell", "local", { type: "local", config: {} }, { contentType: "terminal" })
      );
      await showView(page, "files");
      await page.locator(`[data-testid="file-row-${LISTING_NAMES.notes}"]`).waitFor();
      const field = page.locator("[data-testid=file-browser-filter]");
      await expect(field).toHaveAttribute("placeholder", "Search files");

      await search(page, NO_MATCH);
      await page
        .locator("[data-testid=sidebar]")
        .screenshot({ path: join(DIR, `files-${width}-${theme}.png`) });
      const r = await read(page);
      expect(r, "the File browser block").not.toBeNull();
      expect(r!.underSearch, "the block follows the search").toBe(true);
      expect(r!.title).toBe(`No files match “${NO_MATCH}”.`);
      expect(r!.clear).toBe("Clear search");
      expect(r!.fieldCut).toBe(false);
      expect({ gap: r!.gap, textLeft: r!.textLeft }).toEqual({
        gap: reference!.gap,
        textLeft: reference!.textLeft,
      });
      expect(r!.fieldWidth).toBe(reference!.fieldWidth);

      await page.locator("[data-testid=sidebar] .sidebar-no-results button").click();
      await settle(page);
      await expect(page.locator("[data-testid=sidebar] .sidebar-no-results")).toHaveCount(0);
      await expect(field).toHaveValue("");
      await expect(page.locator(`[data-testid="file-row-${LISTING_NAMES.notes}"]`)).toBeVisible();
    });
  }
}

/**
 * #8576: every view's search answers to the same keys in the real browser:
 * Cmd/Ctrl+F from inside the sidebar focuses it, ArrowDown moves to the first
 * result, Escape clears (explicitly, not by the browser's own search-field
 * clear) and then leaves the field. Enter is checked per view in vitest.
 */
test("every view's search answers to the same keys (#8576)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();

  const field = page.locator("[data-testid=sidebar] .sidebar-search input").first();
  const fieldFocused = () => field.evaluate((el) => el === document.activeElement);
  const problems: string[] = [];
  for (const { view } of VIEWS) {
    await showView(page, view);
    await search(page, "");

    // Cmd/Ctrl+F from the view's toolbar lands in its search, text selected.
    // The harness runs as Desktop Chrome (a Windows user agent): Ctrl.
    await page.locator("[data-testid=sidebar] .sidebar-toolbar button").first().focus();
    await search(page, "a");
    await page.locator("[data-testid=sidebar] .sidebar-toolbar button").first().focus();
    await page.keyboard.press("Control+F");
    if (!(await fieldFocused())) problems.push(`${view}: Cmd/Ctrl+F does not focus the search`);
    const selected = await field.evaluate(
      (el) => (el as HTMLInputElement).selectionEnd! - (el as HTMLInputElement).selectionStart!
    );
    if (selected !== 1) problems.push(`${view}: Cmd/Ctrl+F does not select the query`);

    // Escape clears, and on the empty field leaves it.
    await page.keyboard.press("Escape");
    if ((await field.inputValue()) !== "") problems.push(`${view}: Escape does not clear`);
    if (!(await fieldFocused())) problems.push(`${view}: the first Escape leaves the field`);
    await page.keyboard.press("Escape");
    if (await fieldFocused()) problems.push(`${view}: the second Escape stays in the field`);

    // ArrowDown moves to the first result.
    await field.focus();
    await page.keyboard.press("ArrowDown");
    const onResult = await page.evaluate(() => {
      const el = document.activeElement;
      return (
        !!el?.closest("[data-testid=sidebar]") &&
        !!el?.matches('[role="treeitem"], [data-sidebar-result]')
      );
    });
    if (!onResult) problems.push(`${view}: ArrowDown does not reach the first result`);
  }
  expect(problems).toEqual([]);
});
