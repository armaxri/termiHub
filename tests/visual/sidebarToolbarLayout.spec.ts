/**
 * #8144: every sidebar view's toolbar has one layout. "New…" comes first (in
 * the views that create something), the other actions after it, and at most
 * one "…" — at the toolbar's right edge — never two side by side. The New
 * button follows one label rule ("New ▾" when it opens a menu of kinds,
 * otherwise "New <thing>"), and every action draws its leading icon at one
 * size. Checked at 800x600 with the sidebar at its minimum width and at
 * 1280x800 with the default and a wide sidebar, dark and light
 * (docs/design-system.md, "Header order").
 *
 * #8161: every list view shows the one search (`SidebarSearch`) right under
 * its toolbar, at one left edge and one width, before its sections.
 *
 * #8160, #8167: no toolbar shows an icon-only action beside the "…" (every
 * view), no visible label is cut, and a destructive action (Recent's Clear
 * history…) lives in the "…" — the right edge is never a lone trash button.
 *
 * #8179: Recent's first action is "Quick connect…", which opens its field in
 * the toolbar strip; the search stays the one field under the toolbar.
 *
 * #8178: the views whose list moves to and from a file (Connections,
 * Workspaces, Automations) end their "…" with the one "Import or export…",
 * which is never a toolbar button and never in New ▾.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts
 * sidebarToolbarLayout --workers=1`. The shots land in
 * `test-results/screens/sidebar-toolbar-layout/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import { RECENT_SESSIONS } from "./harness/recentSessions";
import type { VisualHandle } from "./harness/visualHandle";
import { setSidebarWidth, sizeSidebarToMin } from "./sidebarSize";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "sidebar-toolbar-layout");

/**
 * Recorded sessions (so Recent's Clear history… is live) and installed
 * plugins (so Plugins shows its toolbar, not the empty state).
 */
const SCENARIO: VisualScenario = {
  installedPlugins: true,
  answers: { get_session_history: RECENT_SESSIONS },
};

/** The one way to a list's import and export (#8178), last in its "…". */
const importExport = (testId: string) => ({ testId, text: "Import or export…" });

/**
 * Each sidebar view with a toolbar, and whether its first action is a New.
 * In every view no action but the "…" is icon-only (#8160, #8167). `menuHolds`:
 * the actions that must sit in the "…" menu, never inline — the destructive
 * ones and "Import or export…" (#8178) — the last of them ending the menu. `fullLabels`: visible texts
 * that must show whole at every width.
 */
const VIEWS: {
  view: string;
  hasNew: boolean;
  menuHolds?: { testId: string; text: string }[];
  fullLabels?: string[];
}[] = [
  {
    view: "connections",
    hasNew: true,
    menuHolds: [importExport("connection-list-open-import-settings")],
  },
  {
    view: "recent-sessions",
    hasNew: false,
    menuHolds: [{ testId: "recent-sessions-clear", text: "Clear history…" }],
    // Recent's own first action (#8179): its "New".
    fullLabels: ["Quick connect…"],
  },
  { view: "workspaces", hasNew: true, menuHolds: [importExport("workspace-import-export-btn")] },
  { view: "automations", hasNew: true, menuHolds: [importExport("automation-files-btn")] },
  { view: "services", hasNew: true },
  { view: "network-tools", hasNew: true },
  { view: "plugins", hasNew: false, fullLabels: ["Browse plugins…"] },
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
  await page.locator("[data-testid=sidebar] .sidebar-toolbar").first().waitFor();
  await settle(page);
}

/** What the guard reads from a view's toolbar. */
interface ToolbarReading {
  /** Visible, enabled buttons in order: test id, text, popup, leading icon size, box. */
  buttons: {
    testId: string | null;
    text: string;
    menu: boolean;
    ellipsis: boolean;
    icon: number | null;
    left: number;
    right: number;
    /** The label is cut (its text overflows the button). */
    clipped: boolean;
  }[];
  /** The toolbar's content box right edge. */
  contentRight: number;
}

async function readToolbar(page: Page): Promise<ToolbarReading> {
  return page.evaluate(() => {
    const toolbar = document.querySelector<HTMLElement>("[data-testid=sidebar] .sidebar-toolbar")!;
    const box = toolbar.getBoundingClientRect();
    const padRight = parseFloat(getComputedStyle(toolbar).paddingRight) || 0;
    const buttons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>("button"))
      .filter((b) => !b.closest(".ui-toolbar__measure"))
      .filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .map((b) => {
        const r = b.getBoundingClientRect();
        const svg = b.querySelector("svg");
        const cls = svg?.getAttribute("class") ?? "";
        return {
          testId: b.getAttribute("data-testid"),
          text: (b.textContent ?? "").trim(),
          menu: b.getAttribute("aria-haspopup") === "menu",
          ellipsis: /lucide-(ellipsis|more-horizontal)\b/.test(cls),
          icon: svg ? Math.round(svg.getBoundingClientRect().width) : null,
          left: r.left,
          right: r.right,
          clipped: b.scrollWidth > b.clientWidth + 1,
        };
      });
    return { buttons, contentRight: box.right - padRight };
  });
}

/**
 * Window sizes and sidebar widths: the minimum (actions fold into the "…"),
 * the default, and a wide sidebar where every action shows inline — so an
 * icon-only action that only appears when there is room is caught (#8167).
 */
const SIZES = [
  { width: 800, height: 600, sidebar: "min" },
  { width: 1280, height: 800, sidebar: "default" },
  { width: 1280, height: 800, sidebar: "wide" },
] as const;

/** Wide enough for every view's actions to show labelled, inline. */
const WIDE_SIDEBAR = 720;

for (const { width, height, sidebar } of SIZES) {
  for (const theme of ["dark", "light"] as const) {
    const size = sidebar === "wide" ? `${width}-wide` : `${width}`;
    test(`sidebar toolbars share one layout (${width}x${height}, ${sidebar} sidebar, ${theme})`, async ({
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
      if (sidebar === "min") await sizeSidebarToMin(page);
      if (sidebar === "wide") await setSidebarWidth(page, WIDE_SIDEBAR);

      const problems: string[] = [];
      const iconSizes = new Map<number, string[]>();
      for (const { view, hasNew, menuHolds, fullLabels } of VIEWS) {
        await showView(page, view);
        await page
          .locator("[data-testid=sidebar] .sidebar-toolbar")
          .first()
          .screenshot({ path: join(DIR, `${view}-${size}-${theme}.png`) });
        const { buttons, contentRight } = await readToolbar(page);
        if (buttons.length === 0) {
          problems.push(`${view}: the toolbar shows no button`);
          continue;
        }

        // At most one "…", and it ends the strip at the right edge.
        const ellipses = buttons.filter((b) => b.ellipsis);
        if (ellipses.length > 1) problems.push(`${view}: ${ellipses.length} "…" buttons`);
        const more = ellipses[0];
        if (more) {
          if (buttons[buttons.length - 1] !== more)
            problems.push(`${view}: the "…" is not the last control`);
          if (Math.abs(more.right - contentRight) > 1.5)
            problems.push(
              `${view}: the "…" ends at x=${more.right.toFixed(1)}, the toolbar at ${contentRight.toFixed(1)}`
            );
        }

        // Every action but the "…" labelled (#8160, #8167), and no label cut.
        for (const b of buttons) {
          if (!b.ellipsis && b.text === "")
            problems.push(`${view}: ${b.testId ?? "a button"} is icon-only beside the "…"`);
          if (b.clipped) problems.push(`${view}: "${b.text}" is cut`);
        }
        for (const label of fullLabels ?? []) {
          if (!buttons.some((b) => b.text === label))
            problems.push(
              `${view}: no button reads "${label}" (got ${JSON.stringify(buttons.map((b) => b.text))})`
            );
        }

        // Destructive actions live in the "…", which ends the strip (#8160).
        if (menuHolds?.length) {
          if (!more) {
            problems.push(`${view}: no "…" holds ${menuHolds.map((h) => h.text).join(", ")}`);
          } else {
            for (const { testId } of menuHolds)
              if (buttons.some((b) => b.testId === testId))
                problems.push(`${view}: ${testId} sits inline, not in the "…"`);
            const trigger = page.locator("[data-testid=sidebar] .ui-toolbar__overflow").first();
            await trigger.click();
            const items = page.locator('[role="menu"] [role="menuitem"]');
            await items.first().waitFor();
            const last = items.last();
            const want = menuHolds[menuHolds.length - 1];
            if ((await last.getAttribute("data-testid")) !== want.testId)
              problems.push(`${view}: the "…" menu does not end with ${want.testId}`);
            for (const { testId, text } of menuHolds) {
              const item = page.locator(`[role="menu"] [data-testid="${testId}"]`);
              if ((await item.count()) !== 1) problems.push(`${view}: the "…" lacks ${testId}`);
              else if (((await item.textContent()) ?? "").trim() !== text)
                problems.push(
                  `${view}: ${testId} reads "${await item.textContent()}", want "${text}"`
                );
            }
            await page.screenshot({ path: join(DIR, `${view}-${size}-${theme}-menu-open.png`) });
            await page.keyboard.press("Escape");
            await expect(page.locator('[role="menu"]')).toHaveCount(0);
          }
        }

        // New first, labelled by the one rule.
        if (hasNew) {
          const first = buttons[0];
          if (first.menu && first.text !== "New")
            problems.push(`${view}: New opens a menu but reads "${first.text}", want "New"`);
          // New ▾ holds only new things: no import or export (#8178).
          if (first.menu && first.testId) {
            await page.locator(`[data-testid="${first.testId}"]`).first().click();
            const items = page.locator('[role="menu"] [role="menuitem"]');
            await items.first().waitFor();
            for (const text of await items.allTextContents())
              if (/import|export/i.test(text))
                problems.push(`${view}: New ▾ holds "${text.trim()}", want it in the "…"`);
            await page.keyboard.press("Escape");
            await expect(page.locator('[role="menu"]')).toHaveCount(0);
          }
          if (!first.menu && !/^New \S/.test(first.text))
            problems.push(`${view}: the first action reads "${first.text}", want "New <thing>"`);
        }

        for (const b of buttons) {
          if (b.icon === null) continue;
          const at = iconSizes.get(b.icon) ?? [];
          at.push(`${view}:${b.testId ?? b.text}`);
          iconSizes.set(b.icon, at);
        }
      }
      if (iconSizes.size > 1)
        problems.push(`toolbar icons differ in size: ${JSON.stringify([...iconSizes])}`);
      expect(problems).toEqual([]);
    });
  }
}

/**
 * The list views whose list has items in the harness, and what sits directly
 * above their search (#8161). Plugins and Recent are left out: the harness
 * has no plugins and no recent sessions, and the search never shows over an
 * empty list.
 */
const SEARCH_VIEWS: { view: string; above: string }[] = [
  { view: "connections", above: ".sidebar-toolbar" },
  { view: "workspaces", above: ".sidebar-toolbar" },
  { view: "automations", above: ".sidebar-toolbar" },
  { view: "services", above: ".sidebar-toolbar" },
  { view: "network-tools", above: ".sidebar-toolbar" },
];

/** Where a view's search sits, against what is above it and its first section. */
interface SearchReading {
  found: boolean;
  left: number;
  width: number;
  /** Gap from the bottom of what sits above to the search's top. */
  gap: number;
  /** Whether the first section header (if any) comes after the search. */
  sectionsBelow: boolean;
}

for (const [width, height] of [
  [800, 600],
  [1280, 800],
] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`every list view has its search under the toolbar (${width}x${height}, ${theme})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.goto("/tests/visual/harness/index.html");
      await page.waitForFunction(() => window.__visual !== undefined);
      await page.locator("[data-testid=sidebar]").waitFor();
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      if (width === 800) await sizeSidebarToMin(page);

      const problems: string[] = [];
      const readings: Record<string, SearchReading> = {};
      for (const { view, above } of SEARCH_VIEWS) {
        await showView(page, view);
        await page
          .locator("[data-testid=sidebar]")
          .screenshot({ path: join(DIR, `search-${view}-${width}-${theme}.png`) });
        const reading = await page.evaluate((aboveSelector) => {
          const sidebar = document.querySelector<HTMLElement>("[data-testid=sidebar]")!;
          const search = sidebar.querySelector<HTMLElement>(".sidebar-search");
          if (!search) return { found: false, left: 0, width: 0, gap: 0, sectionsBelow: true };
          const box = search.getBoundingClientRect();
          const over = sidebar.querySelector<HTMLElement>(aboveSelector);
          const overBottom = over ? over.getBoundingClientRect().bottom : Number.NaN;
          const section = sidebar.querySelector<HTMLElement>(".sidebar-section-header");
          return {
            found: true,
            left: Math.round(box.left),
            width: Math.round(box.width),
            gap: Math.round(box.top - overBottom),
            sectionsBelow: !section || section.getBoundingClientRect().top >= box.bottom - 0.5,
          };
        }, above);
        readings[view] = reading;
        if (!reading.found) {
          problems.push(`${view}: no search`);
          continue;
        }
        if (!(reading.gap >= 0 && reading.gap <= 1))
          problems.push(`${view}: the search is ${reading.gap}px below ${above}, want 0`);
        if (!reading.sectionsBelow)
          problems.push(`${view}: a section header sits above the search`);
      }
      const found = Object.entries(readings).filter(([, r]) => r.found);
      const lefts = new Set(found.map(([, r]) => r.left));
      const widths = new Set(found.map(([, r]) => r.width));
      if (lefts.size > 1 || widths.size > 1)
        problems.push(`the searches differ in place or width: ${JSON.stringify(readings)}`);
      expect(problems).toEqual([]);
    });
  }
}

/**
 * Every view whose list has sections, with the scenario's plugins installed
 * (#8162). Plugins is here so its one list stays without a section header.
 */
const SECTION_VIEWS = ["connections", "automations", "services", "network-tools", "plugins"];

/** One section header as the guard reads it. */
interface SectionReading {
  title: string;
  /** It has the one chevron. */
  chevron: boolean;
  /** Its title is a disclosure button. */
  toggle: boolean;
  /** Left edge of the title (its chevron). */
  titleLeft: number;
}

for (const [width, height] of [
  [800, 600],
  [1280, 800],
] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`every section header has the one chevron and folds (${width}x${height}, ${theme})`, async ({
      page,
    }) => {
      // #8162: one section header look and behaviour in every view.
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
      const lefts = new Map<number, string[]>();
      for (const view of SECTION_VIEWS) {
        await showView(page, view);
        await page
          .locator("[data-testid=sidebar]")
          .screenshot({ path: join(DIR, `sections-${view}-${width}-${theme}.png`) });
        const headers = await page.evaluate((): SectionReading[] =>
          Array.from(
            document.querySelectorAll<HTMLElement>("[data-testid=sidebar] .sidebar-section-header")
          )
            .filter((h) => h.getBoundingClientRect().height > 0)
            .map((h) => {
              const text = h.querySelector<HTMLElement>(".sidebar-section-header__text");
              const title = h.querySelector<HTMLElement>(".sidebar-section-header__title");
              return {
                title: (text?.textContent ?? "").trim(),
                chevron: h.querySelector(".sidebar-section-header__chevron") !== null,
                toggle:
                  h.querySelector("button[aria-expanded]") !== null ||
                  h.getAttribute("aria-expanded") !== null,
                titleLeft: Math.round(title?.getBoundingClientRect().left ?? 0),
              };
            })
        );
        if (view === "plugins" && headers.length > 0)
          problems.push(`plugins: its one list has a section header (${headers[0]!.title})`);
        for (const h of headers) {
          if (!h.chevron) problems.push(`${view}: "${h.title}" has no chevron`);
          if (!h.toggle) problems.push(`${view}: "${h.title}" does not fold`);
          if (view !== "services") {
            // Services' groups are tree rows; the others share one title edge.
            const at = lefts.get(h.titleLeft) ?? [];
            at.push(`${view}/${h.title}`);
            lefts.set(h.titleLeft, at);
          }
        }
      }
      if (lefts.size > 1)
        problems.push(`section titles start at different x: ${JSON.stringify([...lefts])}`);
      expect(problems).toEqual([]);
    });
  }
}

/** What the Recent quick-connect check reads from the sidebar (#8179). */
interface RecentHeaderReading {
  /** Text fields in the toolbar strip / below it: placeholder and test id. */
  inToolbar: { testId: string | null; placeholder: string }[];
  below: { testId: string | null; placeholder: string }[];
  toolbarHeight: number;
  /** Gap from the toolbar's bottom to the search's top. */
  searchGap: number;
  /** The focused element's test id. */
  focused: string | null;
  /** Placeholders that do not fit their field (cut). */
  cutPlaceholders: string[];
}

async function readRecentHeader(page: Page): Promise<RecentHeaderReading> {
  return page.evaluate(() => {
    const sidebar = document.querySelector<HTMLElement>("[data-testid=sidebar]")!;
    const toolbar = sidebar.querySelector<HTMLElement>(".sidebar-toolbar")!;
    const field = (i: HTMLInputElement) => ({
      testId: i.getAttribute("data-testid"),
      placeholder: i.placeholder,
    });
    const visible = (i: HTMLInputElement) => i.getBoundingClientRect().height > 0;
    const inputs = Array.from(sidebar.querySelectorAll<HTMLInputElement>("input")).filter(visible);
    const search = sidebar.querySelector<HTMLElement>(".sidebar-search");
    return {
      inToolbar: inputs.filter((i) => toolbar.contains(i)).map(field),
      below: inputs.filter((i) => !toolbar.contains(i)).map(field),
      toolbarHeight: Math.round(toolbar.getBoundingClientRect().height),
      searchGap: search
        ? Math.round(search.getBoundingClientRect().top - toolbar.getBoundingClientRect().bottom)
        : Number.NaN,
      focused: document.activeElement?.getAttribute("data-testid") ?? null,
      cutPlaceholders: inputs
        .filter((i) => {
          const style = getComputedStyle(i);
          const ctx = document.createElement("canvas").getContext("2d")!;
          ctx.font = style.font;
          const room =
            i.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          return ctx.measureText(i.placeholder).width > room + 0.5;
        })
        .map((i) => i.placeholder),
    };
  });
}

for (const { width, height, sidebar } of SIZES) {
  for (const theme of ["dark", "light"] as const) {
    const size = sidebar === "wide" ? `${width}-wide` : `${width}`;
    test(`Recent: quick connect is the toolbar's first action, the search the one field under it (${width}x${height}, ${sidebar} sidebar, ${theme})`, async ({
      page,
    }) => {
      // #8179: no toolbar holding only the "…" above two look-alike fields.
      await page.setViewportSize({ width, height });
      await page.addInitScript((s) => {
        window.__VISUAL_SCENARIO__ = s;
      }, SCENARIO);
      await page.goto("/tests/visual/harness/index.html");
      await page.waitForFunction(() => window.__visual !== undefined);
      await page.locator("[data-testid=sidebar]").waitFor();
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      if (sidebar === "min") await sizeSidebarToMin(page);
      if (sidebar === "wide") await setSidebarWidth(page, WIDE_SIDEBAR);
      await showView(page, "recent-sessions");
      await page.locator("[data-testid=recent-sessions-list]").waitFor();
      await settle(page);
      await page
        .locator("[data-testid=sidebar]")
        .screenshot({ path: join(DIR, `recent-quick-connect-${size}-${theme}-rest.png`) });

      const problems: string[] = [];
      const rest = await readToolbar(page);
      const first = rest.buttons[0];
      if (first?.testId !== "recent-sessions-quick-connect" || first.text !== "Quick connect…")
        problems.push(`the first action is ${JSON.stringify(first)}, want "Quick connect…"`);
      if (!rest.buttons[rest.buttons.length - 1]?.ellipsis)
        problems.push(`the "…" does not end the strip`);
      const atRest = await readRecentHeader(page);
      if (atRest.inToolbar.length !== 0)
        problems.push(`at rest the toolbar holds a field: ${JSON.stringify(atRest.inToolbar)}`);
      if (atRest.below.length !== 1 || atRest.below[0]!.testId !== "recent-sessions-search")
        problems.push(`below the toolbar: ${JSON.stringify(atRest.below)}, want the one search`);
      if (!(atRest.searchGap >= 0 && atRest.searchGap <= 1))
        problems.push(`the search is ${atRest.searchGap}px below the toolbar, want 0`);

      // Opened: the field takes the strip (the "…" stays at its right edge) and
      // is focused; it never reads like the search.
      await page.locator("[data-testid=recent-sessions-quick-connect]").click();
      await page.locator("[data-testid=quick-connect-input]").waitFor();
      await settle(page);
      await page
        .locator("[data-testid=sidebar]")
        .screenshot({ path: join(DIR, `recent-quick-connect-${size}-${theme}-open.png`) });
      const open = await readRecentHeader(page);
      if (open.inToolbar.length !== 1 || open.inToolbar[0]!.testId !== "quick-connect-input")
        problems.push(`open, the toolbar holds ${JSON.stringify(open.inToolbar)}`);
      if (open.below.length !== 1 || open.below[0]!.testId !== "recent-sessions-search")
        problems.push(`open, below the toolbar: ${JSON.stringify(open.below)}`);
      if (open.focused !== "quick-connect-input")
        problems.push(`open, focus is on ${open.focused}, want the quick-connect field`);
      if (open.toolbarHeight !== atRest.toolbarHeight)
        problems.push(
          `the strip is ${open.toolbarHeight}px open, ${atRest.toolbarHeight}px at rest`
        );
      if (open.inToolbar[0] && open.inToolbar[0].placeholder === open.below[0]?.placeholder)
        problems.push(`both fields read "${open.inToolbar[0].placeholder}"`);
      const opened = await readToolbar(page);
      const more = opened.buttons[opened.buttons.length - 1];
      if (!more?.ellipsis) problems.push(`open, the "…" does not end the strip`);
      else if (Math.abs(more.right - opened.contentRight) > 1.5)
        problems.push(`open, the "…" ends at ${more.right}, the toolbar at ${opened.contentRight}`);
      for (const b of opened.buttons) if (b.clipped) problems.push(`open, "${b.text}" is cut`);
      if (open.cutPlaceholders.length > 0)
        problems.push(`open, placeholders are cut: ${JSON.stringify(open.cutPlaceholders)}`);

      // Typed: the Connect ↵ joins the field, the "…" still ends the strip, and
      // the history suggestions drop below it.
      await page.keyboard.type("admin");
      await page.locator("[data-testid=quick-connect-submit]").waitFor();
      await settle(page);
      await page
        .locator("[data-testid=sidebar]")
        .screenshot({ path: join(DIR, `recent-quick-connect-${size}-${theme}-typed.png`) });
      const typed = await readToolbar(page);
      if (!typed.buttons[typed.buttons.length - 1]?.ellipsis)
        problems.push(`typed, the "…" does not end the strip`);
      for (const b of typed.buttons) if (b.clipped) problems.push(`typed, "${b.text}" is cut`);

      // The first Escape clears the field; on the empty field Escape gives the
      // strip its action back, focused.
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await settle(page);
      const closed = await readRecentHeader(page);
      if (closed.inToolbar.length !== 0) problems.push(`Escape left the field open`);
      if (closed.focused !== "recent-sessions-quick-connect")
        problems.push(`after Escape, focus is on ${closed.focused}`);
      expect(problems).toEqual([]);
    });
  }
}
