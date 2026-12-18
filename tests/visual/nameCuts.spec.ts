/**
 * #6439: names outside the sidebars are cut in their middle too, the one rule of
 * #6413 (docs/copy-style.md → "Cutting long text"). Opens the dialogs, menus
 * and file lists that show a long name, at the minimum window and the minimum
 * sidebar width, and checks with the shared audit (middleEllipsisAudit.ts)
 * that every cut name loses its middle, never its end, and shows its full text
 * on hover. Each surface must cut at least one name, so the check never
 * passes on a surface that had nothing to cut.
 *
 * Also: an HTTP monitor named by its URL keeps its registrable domain and its
 * last path segment (`api…example.com/…/readiness`), and an agent's name that
 * wraps to a second line is not also cut on its first.
 *
 * #6462: each surface also gets a `<surface>-hover.png`: the first cut name
 * hovered, with the shared tooltip showing it in full, so a reviewer can grade
 * the tooltip too (a native `title` is never drawn in a screenshot).
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts nameCuts`.
 * The shots land in `test-results/screens/name-cuts/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { middleEllipsisProblems } from "./middleEllipsisAudit";
import { sizeSidebarToMin } from "./sidebarSize";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "name-cuts");

test.use({ viewport: { width: 800, height: 600 } });

/** A connection-like name that differs from its siblings only at its end. */
const LONG = "Production database replica in the Frankfurt datacenter";
const LONG_FILE = "quarterly-report-for-the-frankfurt-datacenter-2026-final.pdf";
const LONG_FILE_SPACES = "Minutes of the infrastructure review meeting 2026-12-04.md";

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

async function boot(page: Page, scenario: VisualScenario = {}): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await settle(page);
}

/** Call an app-store action by name; returns what it returns. */
async function store(page: Page, action: string, ...args: unknown[]): Promise<unknown> {
  return page.evaluate(
    ([name, rest]) => window.__visual.store.getState()[name as string](...(rest as unknown[])),
    [action, args] as const
  );
}

async function showSidebar(page: Page, view: string, min = true): Promise<void> {
  await page.evaluate((v) => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== v || state.sidebarCollapsed) state.setSidebarView(v);
  }, view);
  await page.locator("[data-testid=sidebar]").waitFor();
  if (min) {
    await sizeSidebarToMin(page);
  }
  await settle(page);
}

/**
 * How many of the name labels matching `selector` are cut: the label itself
 * (cut at its end) or the head of its middle cut overflows.
 */
function cutCount(selector: string): number {
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((el) =>
    [el, ...Array.from(el.querySelectorAll<HTMLElement>('[class*="__head"]'))].some(
      (box) => box.scrollWidth > box.clientWidth + 1
    )
  ).length;
}

/**
 * Mark the first of `selector`'s labels that is cut (or, with `any`, the first
 * at all); its full text, or null.
 */
function markFirstCut([selector, any]: readonly [string, boolean]): string | null {
  const labels = Array.from(document.querySelectorAll<HTMLElement>(selector));
  const cut = labels.find(
    (el) =>
      any ||
      [el, ...Array.from(el.querySelectorAll<HTMLElement>('[class*="__head"]'))].some(
        (box) => box.scrollWidth > box.clientWidth + 1
      )
  );
  if (!cut) return null;
  cut.setAttribute("data-hover-target", "");
  return cut.textContent;
}

/**
 * Hover the first cut name of `names` (#6462), wait for the shared tooltip to
 * show its full text, and save `<surface>-hover.png`: the surface and the
 * tooltip together. With `any`, the first name is hovered even if it is not
 * cut (a label that moves to a second line instead).
 */
async function hoverShot(
  page: Page,
  surface: string,
  names: string,
  root: string,
  any = false
): Promise<void> {
  const full = await page.evaluate(markFirstCut, [names, any] as const);
  expect.soft(full, `${surface}: a name to hover`).not.toBeNull();
  if (!full) return;
  const name = page.locator("[data-hover-target]").first();
  await name.scrollIntoViewIfNeeded();
  // The row after the hovered one, when the list marks its rows (#6493).
  const nextRow = await name.evaluate((el) => {
    let row = el.closest(
      "[role=option],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=row],li,tr"
    );
    // A box just as high around it (the row and its actions) is the row.
    const height = row?.getBoundingClientRect().height ?? 0;
    while (row?.parentElement && row.parentElement.getBoundingClientRect().height <= height + 1) {
      row = row.parentElement;
    }
    const next = row?.nextElementSibling?.getBoundingClientRect();
    return next ? { x: next.x, y: next.y, width: next.width, height: next.height } : null;
  });
  const box = (await name.boundingBox())!;
  const y = box.y + Math.min(box.height / 2, 8);
  // Hover the start of the name: a row's actions may overlay its end. The
  // first contact arms the tooltip; Radix opens it on the next move.
  await page.mouse.move(box.x + 4, y);
  await page.mouse.move(box.x + 8, y);
  const tooltip = page.locator(".ui-tooltip__content").filter({ hasText: full.trim() }).first();
  const shown = await tooltip
    .waitFor({ state: "visible", timeout: 3000 })
    .then(() => true)
    .catch(() => false);
  expect.soft(shown, `${surface}: hovering a cut name shows it in full`).toBe(true);
  await page.evaluate(() =>
    document.querySelector("[data-hover-target]")?.removeAttribute("data-hover-target")
  );
  if (!shown) return;
  // Wait out the tooltip's fade-in so the shot shows it settled.
  await page.waitForTimeout(250);
  // The whole tooltip lies inside the window, and every line of its text
  // inside the tooltip (#6493): a long URL wraps rather than running past the
  // tooltip's edge, where neither a reader nor the hover shot sees it.
  const view = page.viewportSize()!;
  const extent = await tooltip.evaluate((el) => {
    const own = el.getBoundingClientRect();
    const box = { left: own.left, top: own.top, right: own.right, bottom: own.bottom };
    const out = { ...box };
    // Every drawn line of text; not Radix's hidden copy for screen readers
    // (`role=tooltip`, one unwrapped line in a clipped 1px box).
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest("[role=tooltip]")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const line of Array.from(range.getClientRects())) {
        out.left = Math.min(out.left, line.left);
        out.top = Math.min(out.top, line.top);
        out.right = Math.max(out.right, line.right);
        out.bottom = Math.max(out.bottom, line.bottom);
      }
    }
    return { box, text: out };
  });
  const { box: tip, text } = extent;
  expect
    .soft(
      tip.left >= 0 &&
        tip.top >= 0 &&
        tip.right <= view.width + 0.5 &&
        tip.bottom <= view.height + 0.5,
      `${surface}: the tooltip lies inside the window (${JSON.stringify(tip)})`
    )
    .toBe(true);
  expect
    .soft(
      text.right <= tip.right + 0.5 && text.bottom <= tip.bottom + 0.5,
      `${surface}: the tooltip's text lies inside it (${JSON.stringify(extent)})`
    )
    .toBe(true);
  if (nextRow) {
    // Beside the row or above it, never on the row the pointer moves to next.
    const covers =
      tip.left < nextRow.x + nextRow.width &&
      tip.right > nextRow.x &&
      tip.top < nextRow.y + nextRow.height &&
      tip.bottom > nextRow.y;
    expect.soft(covers, `${surface}: the tooltip leaves the next row in view`).toBe(false);
  }
  const boxes = [await page.locator(root).first().boundingBox(), await tooltip.boundingBox()];
  const pad = 8;
  const x0 = Math.max(0, Math.min(...boxes.map((b) => b!.x)) - pad);
  const y0 = Math.max(0, Math.min(...boxes.map((b) => b!.y)) - pad);
  const x1 = Math.min(view.width, Math.max(...boxes.map((b) => b!.x + b!.width)) + pad);
  const y1 = Math.min(view.height, Math.max(...boxes.map((b) => b!.y + b!.height)) + pad);
  await page.screenshot({
    path: join(DIR, `${surface}-hover.png`),
    clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
  });
  // Rest the pointer again, like a real one leaving in steps.
  await page.mouse.move(view.width - 1, view.height - 1, { steps: 4 });
  await expect(page.locator(".ui-tooltip__content")).toHaveCount(0);
}

/**
 * The tab-group chips whose tail does not show whole (#6491): the tail runs
 * past its chip, or the chip past the strip's edge. A chip that does not fit
 * belongs in the strip's "N more" menu instead.
 */
function clippedChipTails(): string[] {
  const strip = document.querySelector<HTMLElement>("[data-testid=tab-group-chips]");
  if (!strip) return ["no tab-group chip strip"];
  const edge = strip.getBoundingClientRect().right;
  return Array.from(strip.querySelectorAll<HTMLElement>(".tab-group-chip")).flatMap((chip) => {
    const chipRight = chip.getBoundingClientRect().right;
    const tail = chip.querySelector<HTMLElement>(".ui-truncate__tail");
    const tailRight = tail ? tail.getBoundingClientRect().right : chipRight;
    const name = chip.dataset.tabGroupName ?? "";
    if (chipRight > edge + 0.5) return [`${name}: chip runs past the strip`];
    if (tailRight > chipRight + 0.5) return [`${name}: tail runs past its chip`];
    return [];
  });
}

/**
 * Audit the page, require a cut name, and screenshot the surface at rest and,
 * unless `hover` is false, hovered.
 */
async function check(
  page: Page,
  surface: string,
  names: string,
  root = "body",
  hover = true
): Promise<void> {
  await settle(page);
  const problems = await page.evaluate(middleEllipsisProblems);
  expect.soft(problems, `${surface}: names are cut in their middle`).toEqual([]);
  expect
    .soft(await page.evaluate(cutCount, names), `${surface}: a name is cut (seed a longer one)`)
    .toBeGreaterThan(0);
  await page
    .locator(root)
    .first()
    .screenshot({ path: join(DIR, `${surface}.png`) });
  if (hover) await hoverShot(page, surface, names, root);
}

test("dialogs cut a long name in its middle", async ({ page }) => {
  await boot(page);
  await store(page, "setPendingWindowClose", {
    sessions: [
      {
        tabId: "t1",
        sessionId: "s1",
        title: LONG,
        connectionType: "ssh",
        contentType: "terminal",
        outcome: "detach",
      },
      {
        tabId: "t2",
        sessionId: "s2",
        title: `${LONG} (standby)`,
        connectionType: "ssh",
        contentType: "terminal",
        outcome: "terminate",
      },
    ],
    otherWindows: [{ label: "main" }],
    dirtyEditors: [{ tabId: "e1", title: LONG_FILE, movable: true }],
    otherTabs: [],
  });
  await page.getByRole("dialog").waitFor();
  await check(page, "close-window", ".close-window-decision__row-name", "[role=dialog]");
});

test("the command palette cuts a long name in its middle", async ({ page }) => {
  // Workspaces whose names are longer than the palette is wide.
  const long = `${LONG} and the standby in the Amsterdam datacenter, morning shift`;
  await boot(page, {
    answers: {
      get_workspaces: [
        { id: "ws-long-1", name: `${long} 1`, connectionCount: 3 },
        { id: "ws-long-2", name: `${long} 2`, connectionCount: 3 },
      ],
    },
  });
  await store(page, "setCommandPaletteOpen", true);
  await page.getByRole("dialog").waitFor();
  await page.keyboard.type("frankfurt");
  await check(
    page,
    "command-palette",
    ".command-palette__label, .command-palette__target",
    "[role=dialog]"
  );
});

test("tab group chips and the tab list cut a long name in its middle", async ({ page }) => {
  await boot(page);
  const first = (await store(page, "addTabGroup", `${LONG} A`)) as string;
  await store(page, "addTabGroup", `${LONG} B`);
  await store(page, "setActiveTabGroup", first);
  // Enough tabs that some are out of view: the tab list offers them all.
  for (let i = 1; i <= 8; i++) {
    // Longer than the tab list is wide (its menu grows to its widest row).
    const name =
      i % 2
        ? LONG_FILE.replace(
            "final",
            `prepared-for-the-operations-team-and-the-datacenter-leads-in-frankfurt-and-amsterdam-v${i}`
          )
        : LONG_FILE_SPACES.replace(
            "meeting",
            "meeting with the operations team and the datacenter leads in Frankfurt and Amsterdam"
          ).replace("04", `0${i}`);
    await store(page, "openEditorTab", `/home/visual/${name}`, false);
  }
  await settle(page);
  await check(page, "tab-group-chips", ".tab-group-chip__name", ".tab-group-chips, body");
  expect.soft(await page.evaluate(clippedChipTails), "tab-group-chips: whole tails").toEqual([]);
  await page.locator("[data-testid=tab-bar-more]").click();
  await page.locator("[data-testid=tab-bar-more-menu]").waitFor();
  await check(page, "tab-list-menu", ".tab-list-menu__title", "[data-testid=tab-bar-more-menu]");
});

test("tab group chips that do not fit move into the N more menu", async ({ page }) => {
  await boot(page);
  // Longer than the menu is wide, so its rows are cut too.
  const long = `${LONG} and the standby in the Amsterdam datacenter, morning shift`;
  const first = (await store(page, "addTabGroup", `${long} A`)) as string;
  for (const site of ["B", "C", "D"]) await store(page, "addTabGroup", `${long} ${site}`);
  await store(page, "setActiveTabGroup", first);
  await settle(page);
  expect.soft(await page.evaluate(clippedChipTails), "tab-group-overflow: whole tails").toEqual([]);
  const more = page.locator("[data-testid=tab-group-more]");
  await expect(more).toBeVisible();
  await page
    .locator(".tab-group-chips, body")
    .first()
    .screenshot({ path: join(DIR, "tab-group-overflow.png") });
  await more.click();
  await page.locator("[data-testid=tab-group-more-menu]").waitFor();
  await check(
    page,
    "tab-group-more-menu",
    "[data-testid=tab-group-more-menu] .tab-list-menu__title",
    "[data-testid=tab-group-more-menu]"
  );
});

test("file names keep their end in the file browser", async ({ page }) => {
  const entries = [LONG_FILE, LONG_FILE_SPACES, "notes.md"].map((name) => ({
    name,
    path: `/home/visual/${name}`,
    isDirectory: false,
    size: 1834,
    modified: "2026-10-01T12:00:00Z",
    permissions: null,
  }));
  await boot(page, { fileListing: true, answers: { local_list_dir: entries } });
  await showSidebar(page, "files");
  await page.locator(".file-browser__name").first().waitFor();
  await check(page, "file-browser", ".file-browser__name", "[data-testid=sidebar]");
});

test("the plugin list cuts a long plugin name in its middle", async ({ page }) => {
  const plugin = (id: string, name: string) => ({
    manifest: {
      id,
      name,
      version: "1.0.0",
      author: "visual",
      description: "Open shells in the pods of a cluster",
      license: "MIT",
      apiVersion: "1.1",
      platforms: ["linux", "macos", "windows"],
      permissions: [],
      extensions: {},
    },
    state: "enabled",
  });
  await boot(page, {
    answers: {
      list_plugins: [
        plugin("kube-a", "Kubernetes exec for the Frankfurt production cluster"),
        plugin("kube-b", "Kubernetes exec for the Frankfurt staging cluster"),
      ],
    },
  });
  await showSidebar(page, "plugins");
  // A plugin row is a SidebarListItem (#7967).
  await page.locator(".plugin-row .sidebar-list-item__name").first().waitFor();
  await check(page, "plugins", ".plugin-row .sidebar-list-item__name", "[data-testid=sidebar]");
});

test("transfer pane rows keep the end of a long file name", async ({ page }) => {
  // Two 420px panes side by side are 912px wide: the whole gallery in view (#6452).
  await page.setViewportSize({ width: 960, height: 1000 });
  await page.goto("/tests/visual/harness/transfer-pane-paths.html");
  await page.locator("[data-testid=transfer-pane-paths-gallery]").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await check(
    page,
    "transfer-pane",
    ".transfer-pane__name",
    "[data-testid=transfer-pane-paths-gallery]"
  );
});

test("a monitor's URL keeps its domain and its last segment", async ({ page }) => {
  await boot(page);
  await showSidebar(page, "network-tools");
  const url = page.locator("[data-testid=monitor-url-mon-api]");
  await url.waitFor();
  await settle(page);
  // What is drawn: every piece that is not cut, or the "…" it is cut to.
  const shown = await url.evaluate((el) => {
    const domain = el.querySelector<HTMLElement>(".url-cut__domain");
    const last = el.querySelector<HTMLElement>(".url-cut__last");
    const whole = (box: HTMLElement | null) => !!box && box.scrollWidth <= box.clientWidth + 1;
    return {
      domain: domain?.textContent ?? null,
      domainWhole: whole(domain),
      last: last?.textContent ?? null,
      lastWhole: whole(last),
      text: el.textContent,
    };
  });
  expect
    .soft(shown.text, "the whole URL is the label's text")
    .toBe("api.staging.example.com/v2/health/readiness");
  expect.soft(shown.domain, "the registrable domain is its own piece").toBe("example.com/");
  expect.soft(shown.domainWhole, "the domain is never cut").toBe(true);
  expect.soft(shown.last, "the last segment is its own piece").toBe("/readiness");
  expect.soft(shown.lastWhole, "the last segment is never cut").toBe(true);
  expect.soft(await page.evaluate(middleEllipsisProblems)).toEqual([]);
  await page.locator("[data-testid=sidebar]").screenshot({ path: join(DIR, "monitor-url.png") });
  // At this width the path moves to a second line rather than being cut: the
  // row's tooltip still names the whole URL.
  await hoverShot(
    page,
    "monitor-url",
    "[data-testid=monitor-url-mon-api]",
    "[data-testid=sidebar]",
    true
  );
});

test("a monitor's URL uses its row and keeps its full host where it fits (#6503)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await boot(page);
  await showSidebar(page, "network-tools", false);
  await page.locator("[data-testid=monitor-url-mon-api]").waitFor();
  await settle(page);
  const rows = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-testid^=monitor-url-]")).map(
      (label) => {
        const sidebar = document.querySelector<HTMLElement>("[data-testid=sidebar]")!;
        const row = label.closest<HTMLElement>(".sidebar-list-item")!;
        const host = label.querySelector<HTMLElement>("[data-drop=host]");
        // The first line as written: the scheme and host up to the domain.
        const firstLine = ["url-cut__head", "url-cut__drop[data-drop=host]", "url-cut__domain"]
          .map((cls) => label.querySelector(`.${cls}`)?.textContent ?? "")
          .join("");
        const probe = document.createElement("span");
        probe.textContent = firstLine;
        probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
        label.querySelector(".url-cut")?.appendChild(probe);
        const firstLineWidth = probe.getBoundingClientRect().width;
        probe.remove();
        return {
          text: label.textContent ?? "",
          hostCut: !!host && host.style.width !== "",
          hostFits: firstLineWidth <= label.clientWidth,
          // How far the row stops short of the sidebar's trailing edge.
          rowInset: sidebar.getBoundingClientRect().right - row.getBoundingClientRect().right,
        };
      }
    )
  );
  expect(rows.length, "the mock has monitors named by their URL").toBeGreaterThan(0);
  for (const row of rows) {
    expect
      .soft(row.hostCut && row.hostFits, `${row.text}: the full host fits, not cut`)
      .toBe(false);
    expect.soft(row.rowInset, `${row.text}: the row runs to the sidebar's edge`).toBeLessThan(2);
  }
  // At this width api.staging.example.com fits whole.
  expect.soft(rows.find((r) => r.text.startsWith("api."))?.hostCut).toBe(false);

  const refresh = page.locator("[data-testid=network-refresh-monitors]");
  await expect.soft(refresh, "Refresh is labelled, not an icon only").toHaveText("Refresh");
  await expect.soft(refresh).toBeInViewport();
  await page
    .locator("[data-testid=network-monitors-section]")
    .screenshot({ path: join(DIR, "monitor-url-wide.png") });
});

test("an agent name on two lines is not also cut on its first", async ({ page }) => {
  await boot(page);
  await showSidebar(page, "connections");
  await page.locator(".connection-list__group-title").first().waitFor();
  await settle(page);
  const titles = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".connection-list__group-title")).map(
      (el) => {
        const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 16;
        const lines = Math.round(el.getBoundingClientRect().height / lineHeight);
        // Every box on the first line that the browser ellipsized.
        const top = el.getBoundingClientRect().top;
        const cutOnFirst = Array.from(el.querySelectorAll<HTMLElement>("*")).some(
          (box) =>
            box.getBoundingClientRect().top < top + lineHeight / 2 &&
            box.children.length === 0 &&
            box.scrollWidth > box.clientWidth + 1
        );
        return { text: el.textContent ?? "", lines, cutOnFirst };
      }
    )
  );
  const wrapped = titles.filter((t) => t.lines > 1);
  expect.soft(wrapped.length, "a long agent name wraps at the minimum width").toBeGreaterThan(0);
  for (const t of wrapped) {
    expect.soft(t.cutOnFirst, `"${t.text}": its first line is whole`).toBe(false);
  }
  expect.soft(await page.evaluate(middleEllipsisProblems)).toEqual([]);
  await page.locator("[data-testid=sidebar]").screenshot({ path: join(DIR, "agent-names.png") });
  // The header names the agent in full, with its address and version, in the
  // shared tooltip (#6466).
  await hoverShot(page, "agent-names", ".connection-list__group-title", "[data-testid=sidebar]");
});

/** Two names that share their start and part at one word (#6461). */
const KUBE_PRODUCTION = "Kubernetes exec for the Frankfurt production cluster";
const KUBE_STAGING = "Kubernetes exec for the Frankfurt staging cluster";

/**
 * The same pair, with parting words short enough that an automation or
 * schedule row at the minimum sidebar width has room for them, a head and its "…".
 * The long pair gets the plain cut there (#6471), which keeps only `cluster`.
 */
const KUBE_PROD_SHORT = "Kubernetes exec for the Frankfurt prod cluster";
const KUBE_STAGE_SHORT = "Kubernetes exec for the Frankfurt stage cluster";

/** The tails the names of `selector` keep when cut (the part after the "…"). */
function tails(selector: string): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).map(
    (el) => el.querySelector(".ui-truncate__tail")?.textContent ?? ""
  );
}

/** Every name of `selector` is cut, and no two keep the same tail. */
async function expectDistinctCuts(page: Page, surface: string, names: string): Promise<void> {
  const kept = await page.evaluate(tails, names);
  expect
    .soft(kept.every(Boolean), `${surface}: every name is cut (${kept.join(" | ")})`)
    .toBe(true);
  expect.soft(new Set(kept).size, `${surface}: the cut names stay distinct`).toBe(kept.length);
}

/** Each of a shared-prefix pair keeps the word that tells it apart (#6461). */
async function expectPartingWords(
  page: Page,
  surface: string,
  names: string,
  words: readonly [string, string] = ["production cluster", "staging cluster"]
): Promise<void> {
  const kept = await page.evaluate(tails, names);
  expect
    .soft(kept, `${surface}: each name keeps the word where it parts`)
    .toEqual(
      expect.arrayContaining([expect.stringContaining(words[0]), expect.stringContaining(words[1])])
    );
}

test("sibling names in the connection tree keep the word where they part", async ({ page }) => {
  const connection = (id: string, name: string) => ({
    id,
    name,
    folderId: null,
    config: { type: "local", config: {} },
  });
  await boot(page, {
    extraConnections: [
      connection("kube-production", KUBE_PRODUCTION),
      connection("kube-staging", KUBE_STAGING),
    ],
  });
  await showSidebar(page, "connections");
  const labels = "[data-testid^=connection-item-kube-] .connection-tree__label";
  await page.locator(labels).first().waitFor();
  await settle(page);
  await expectPartingWords(page, "connection-tree-siblings", labels);
  // A tree row names itself in its native title, so the label has no tooltip
  // to hover (#6413): audit and screenshot the tree at rest.
  expect.soft(await page.evaluate(middleEllipsisProblems)).toEqual([]);
  expect.soft(await page.evaluate(cutCount, labels), "the pair is cut").toBe(2);
  await page
    .locator("[data-testid=sidebar]")
    .screenshot({ path: join(DIR, "connection-tree-siblings.png") });
  // Hovering a row shows its Connect button beside the name (#6632): the tail
  // and its parting word stay, the button covers none of it.
  await page.locator("[data-testid=connection-item-kube-production]").hover();
  await expect(page.locator("[data-testid=connection-connect-kube-production]")).toHaveCSS(
    "opacity",
    "1"
  );
  await settle(page);
  await expectPartingWords(page, "connection-tree-siblings (hovered)", labels);
  expect
    .soft(
      await page.evaluate(tailOverlap, "kube-production"),
      "connection-tree-siblings: the hovered name's tail ends before the Connect button"
    )
    .toBeLessThanOrEqual(0);
});

/**
 * How far the cut name's last glyph runs past the left edge of the row's
 * Connect button (#6632): positive means the button covers the name's tail.
 */
function tailOverlap(id: string): number | null {
  const row = document.querySelector<HTMLElement>(`[data-testid="connection-item-${id}"]`);
  const button = document.querySelector<HTMLElement>(`[data-testid="connection-connect-${id}"]`);
  const label = row?.querySelector<HTMLElement>(".connection-tree__label");
  if (!row || !button || !label) return null;
  // The visible tail: the middle cut's tail box, else the label's own text.
  const tail = label.querySelector<HTMLElement>(".ui-truncate__tail") ?? label;
  const range = document.createRange();
  range.selectNodeContents(tail);
  const textRight = Math.max(...Array.from(range.getClientRects()).map((r) => r.right));
  const boxRight = Math.min(textRight, label.getBoundingClientRect().right);
  return boxRight - button.getBoundingClientRect().left;
}

test("the hover Connect button never covers a cut name's tail (#6632)", async ({ page }) => {
  await boot(page, {
    extraConnections: [
      { id: "long-name", name: LONG, folderId: null, config: { type: "local", config: {} } },
    ],
  });
  await showSidebar(page, "connections");
  const row = page.locator("[data-testid=connection-item-long-name]");
  await row.waitFor();
  const label = "[data-testid=connection-item-long-name] .connection-tree__label";
  await settle(page);
  expect.soft(await page.evaluate(cutCount, label), "the long name is cut").toBe(1);
  const atRest = await page.evaluate(
    (id) => document.querySelector(`[data-testid="connection-item-${id}"]`)?.textContent,
    "long-name"
  );
  await row.hover();
  const button = page.locator("[data-testid=connection-connect-long-name]");
  await expect(button).toHaveCSS("opacity", "1");
  await settle(page);
  const overlap = await page.evaluate(tailOverlap, "long-name");
  expect(overlap, "the Connect button is rendered").not.toBeNull();
  expect
    .soft(overlap ?? 0, "the name's tail ends before the Connect button")
    .toBeLessThanOrEqual(0);
  // The slot squeezes only the head: hovering never re-cuts the name (#6495).
  expect
    .soft(
      await page.evaluate(
        (id) => document.querySelector(`[data-testid="connection-item-${id}"]`)?.textContent,
        "long-name"
      ),
      "hovering keeps the same cut"
    )
    .toBe(atRest);
  await page
    .locator("[data-testid=sidebar]")
    .screenshot({ path: join(DIR, "connection-tree-hover-connect.png") });
});

test("sibling names in automations and schedules keep the word where they part", async ({
  page,
}) => {
  const STAMP = "2026-10-01T12:00:00Z";
  const automation = (id: string, name: string) => ({
    id,
    name,
    tags: [],
    steps: [{ kind: "send-command", command: "kubectl get pods" }],
    triggers: [],
    createdAt: STAMP,
    updatedAt: STAMP,
  });
  const schedule = (id: string, name: string, automationId: string) => ({
    id,
    name,
    running: false,
    action: { kind: "automation", automationId },
    targets: { kind: "connections", connectionIds: [] },
    rule: { kind: "daily", time: "02:00" },
    missedRuns: "skip",
    enabled: true,
    createdAt: STAMP,
    updatedAt: STAMP,
  });
  await boot(page, {
    automationData: {
      automations: [automation("a-prod", KUBE_PROD_SHORT), automation("a-stag", KUBE_STAGE_SHORT)],
      runs: [],
      schedules: {
        paused: false,
        schedules: [
          schedule("s-prod", KUBE_PROD_SHORT, "a-prod"),
          schedule("s-stag", KUBE_STAGE_SHORT, "a-stag"),
        ],
      },
    },
  });
  await showSidebar(page, "automations");
  await page.locator("[data-testid=schedules-section-toggle]").click();
  const automations = "[data-testid^=automation-name-]";
  const schedules = "[data-testid^=schedule-name-]";
  await page.locator(automations).first().waitFor();
  await page.locator(schedules).first().waitFor();
  await settle(page);
  const parting = ["prod cluster", "stage cluster"] as const;
  await expectPartingWords(page, "automations-siblings", automations, parting);
  await expectPartingWords(page, "schedules-siblings", schedules, parting);
  await expectDistinctCuts(page, "automations-siblings", automations);
  await expectDistinctCuts(page, "schedules-siblings", schedules);
  // Their sublines name the same automations: each keeps the word it parts
  // at too, never a shared "Kubernetes exec for…" (#6494).
  const sublines = "[data-testid^=schedule-what-action-]";
  await expectPartingWords(page, "schedule-sublines-siblings", sublines, parting);
  await expectDistinctCuts(page, "schedule-sublines-siblings", sublines);
  // An automation row is the tree's plain row since #8097 (PR #8099): like a
  // connection row it names itself in full in its native title, so its label
  // has no tooltip to hover (#6413). Audit and shoot it at rest.
  await check(page, "automations-siblings", automations, "[data-testid=sidebar]", false);
  for (const [id, name] of [
    ["a-prod", KUBE_PROD_SHORT],
    ["a-stag", KUBE_STAGE_SHORT],
  ] as const) {
    expect
      .soft(
        await page.locator(`[data-testid=automation-item-${id}]`).getAttribute("title"),
        `automations-siblings: ${id}'s row names it in full in its title`
      )
      .toContain(name);
  }
});

test("a sibling tail never leaves its head without its ellipsis (#6471)", async ({ page }) => {
  await page.goto("/tests/visual/harness/sibling-cuts.html");
  await page.locator("[data-testid=sibling-cuts-gallery]").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // No hover shot: the gallery is static markup with no shared tooltip.
  await check(
    page,
    "sibling-cuts",
    ".sibling-cuts__row",
    "[data-testid=sibling-cuts-gallery]",
    false
  );
  // Every row shows its "…": the sibling tail where the head keeps `K…`, the
  // plain tail where it would not.
  const tails = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".sibling-cuts__row")).map((row) => ({
      width: Number(row.dataset.width),
      name: row.title,
      tail: row.querySelector(".ui-truncate__tail")?.textContent ?? "",
    }))
  );
  const prod = tails.filter((t) => t.name.includes("production"));
  expect(prod.find((t) => t.width === 200)?.tail).toBe("production cluster");
  expect(prod.find((t) => t.width === 110)?.tail).toBe("cluster");

  // The audit catches the bare stub: a head squeezed below `K…` by its tail.
  const flagged = await page.evaluate(() => {
    const row = document.createElement("div");
    row.title = "Kubernetes exec for the Frankfurt production cluster";
    row.style.cssText = "display:flex;overflow:hidden;white-space:nowrap;font-size:13px";
    row.innerHTML =
      '<span class="ui-truncate ui-truncate--middle ui-truncate--fill">' +
      '<span class="ui-truncate__head">Kubernetes exec for the Frankfurt </span>' +
      '<span class="ui-truncate__tail">production cluster</span></span>';
    document.body.appendChild(row);
    const tail = row.querySelector<HTMLElement>(".ui-truncate__tail")!;
    // Room for the tail and a sliver of the head: `K`, no "…".
    row.style.width = `${Math.ceil(tail.getBoundingClientRect().width) + 6}px`;
    return row.getBoundingClientRect().width;
  });
  expect(flagged).toBeGreaterThan(0);
  const problems = await page.evaluate(middleEllipsisProblems);
  expect(problems.some((p) => p.includes('no room for its "…" (#6471)'))).toBe(true);
});

test("a squeezed head never leaves a gap after its ellipsis (#6484)", async ({ page }) => {
  await page.goto("/tests/visual/harness/sibling-cuts.html");
  await page.locator("[data-testid=sibling-cuts-gallery]").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
  // The gallery's 180px row gave its head 0.4px less than its snapped width
  // (`Kubernete…  production cluster`): the #6471 test audits it with the rest.

  // The audit catches the gap: a head with room for `Kubernetes` and the "…"
  // as a span lays it out, but not as the browser reserves it, draws
  // `Kubernete…` and leaves the width of `s` blank before its tail.
  const planted = await page.evaluate(() => {
    const row = document.createElement("div");
    row.title = "Kubernetes exec for the Frankfurt production cluster";
    row.style.cssText = "display:flex;overflow:hidden;white-space:nowrap;font-size:13px";
    row.innerHTML =
      '<span class="ui-truncate ui-truncate--middle ui-truncate--fill">' +
      '<span class="ui-truncate__head">Kubernetes exec for the Frankfurt </span>' +
      '<span class="ui-truncate__tail">production cluster</span></span>';
    document.body.appendChild(row);
    const head = row.querySelector<HTMLElement>(".ui-truncate__head")!;
    const tail = row.querySelector<HTMLElement>(".ui-truncate__tail")!;
    const range = document.createRange();
    range.setStart(head.firstChild!, 0);
    range.setEnd(head.firstChild!, "Kubernetes".length);
    const probe = document.createElement("span");
    probe.textContent = "…";
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
    head.appendChild(probe);
    const spanEllipsis = probe.getBoundingClientRect().width;
    probe.remove();
    // A layout unit (1/64 px) more than the prefix and the span's "…".
    const headWidth = range.getBoundingClientRect().width + spanEllipsis + 1 / 64;
    row.style.width = `${headWidth + tail.getBoundingClientRect().width}px`;
    return head.getBoundingClientRect().width;
  });
  expect(planted).toBeGreaterThan(0);
  const problems = await page.evaluate(middleEllipsisProblems);
  expect(
    problems.some(
      (p) => p.startsWith('"Kubernetes exec for the Frankfurt |') && p.includes("(#6405)")
    )
  ).toBe(true);
});
