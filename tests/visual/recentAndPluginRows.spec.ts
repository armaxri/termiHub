/**
 * Recent sessions, Plugins and the Services offline agent on the shared tree
 * row (#8147): the last lists that drew the second row implementation. Each row
 * at rest is a Connections row (one line, a folder row's height, at most one
 * mark, no control showing until it is pointed at, focused or selected), and
 * no row is drawn selected before the user picks one. A Recent row's Connect
 * is the Connections ▷, revealed on hover.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts recentAndPluginRows --workers=1`.
 * The shots land in `test-results/screens/recent-plugin-rows/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { busyRestRows, selectedRestRows } from "./sharedRowAudit";
import { INSTALLED_PLUGIN_IDS, INSTALLED_PLUGINS } from "./harness/installedPlugins";
import { RECENT_SESSIONS } from "./harness/recentSessions";
import { sizeSidebarToMin } from "./sidebarSize";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "recent-plugin-rows");
const id = (testId: string) => `[data-testid="${testId}"]`;

/** The sidebars this spec checks, each with the rows it seeds. */
const LISTS = [
  {
    name: "recent",
    view: "recent-sessions",
    list: id("recent-sessions-list"),
    scenario: { answers: { get_session_history: RECENT_SESSIONS } },
  },
  {
    name: "plugins",
    view: "plugins",
    list: id("plugin-rows"),
    scenario: { installedPlugins: true },
  },
] as const satisfies readonly {
  name: string;
  view: string;
  list: string;
  scenario: VisualScenario;
}[];

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await page.waitForTimeout(100);
}

async function boot(page: Page, scenario: VisualScenario, view: string, theme: string) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(
    ([v, t]) => {
      const state = window.__visual.store.getState() as unknown as {
        sidebarView: string;
        sidebarCollapsed: boolean;
        setSidebarView(view: string): void;
      };
      if (state.sidebarView !== v || state.sidebarCollapsed) state.setSidebarView(v);
      window.__visual.applyTheme(t);
    },
    [view, theme] as const
  );
  await page.locator(id("sidebar")).waitFor();
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of ["dark", "light"] as const) {
    for (const entry of LISTS) {
      test(`${entry.name}: every row at rest is a Connections row (${size}, ${theme})`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport);
        await boot(page, entry.scenario, entry.view, theme);
        if (viewport.width === 800) await sizeSidebarToMin(page);
        const rows = page.locator(`${entry.list} [role=treeitem]`);
        await rows.first().waitFor();
        expect
          .soft(await page.locator(`${entry.list} .tree-list-row`).count())
          .toBe(await rows.count());
        await page.mouse.move(viewport.width - 1, viewport.height - 1);
        await settle(page);
        const selector = `${entry.list} .tree-list-row`;
        expect.soft(await page.evaluate(busyRestRows, selector), "at rest").toEqual([]);
        expect.soft(await page.evaluate(selectedRestRows, selector), "selected").toEqual([]);
        await page
          .locator(id("sidebar"))
          .screenshot({ path: join(DIR, `${entry.name}--rest--${size}--${theme}.png`) });

        // Hovered: the row's one action and "…" show beside the name.
        await rows.first().hover();
        await settle(page);
        await page
          .locator(id("sidebar"))
          .screenshot({ path: join(DIR, `${entry.name}--hover--${size}--${theme}.png`) });
      });
    }
  }
}

test("recent: Connect is the Connections ▷, shown only on hover", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await boot(page, LISTS[0].scenario, "recent-sessions", "dark");
  const key = RECENT_SESSIONS[0].dedupKey;
  const connect = page.locator(id(`recent-session-connect-${key}`));
  await page.locator(id(`recent-session-${key}`)).waitFor();
  await page.mouse.move(1279, 799);
  await settle(page);
  // The same class as a connection's Connect: the same slot, the same reveal.
  await expect(connect).toHaveClass(/connection-tree__connect/);
  // One Connect glyph (#8266, #8267): the row's Connect and Quick connect… draw
  // the triangle, never the Automations bolt.
  await expect(connect.locator("svg.lucide-play")).toHaveCount(1);
  await expect(
    page.locator(id("recent-sessions-quick-connect")).locator("svg.lucide-play")
  ).toHaveCount(1);
  await expect(page.locator(`${id("sidebar")} svg.lucide-zap`)).toHaveCount(0);
  expect(await connect.evaluate((el) => getComputedStyle(el).opacity)).toBe("0");
  await page.locator(id(`recent-session-${key}`)).hover();
  await settle(page);
  expect(await connect.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
});

test("plugins: an Off plugin reveals Switch on, and its row and detail say one word (#8176)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  // The Kubernetes plugin switched off by the user; Syslog Highlighter was
  // switched off by the host after 3 crashes.
  const scenario: VisualScenario = {
    installedPlugins: true,
    answers: {
      list_plugins: INSTALLED_PLUGINS.map((p) =>
        p.manifest.id === INSTALLED_PLUGIN_IDS.active ? { ...p, state: "disabled" } : p
      ),
    },
  };
  await boot(page, scenario, "plugins", "dark");
  await sizeSidebarToMin(page);
  const opacity = (testId: string) =>
    page.locator(id(testId)).evaluate((el) => getComputedStyle(el).opacity);
  for (const { pid, word, tone } of [
    { pid: INSTALLED_PLUGIN_IDS.active, word: "Off", tone: /tree-row-mark--muted/ },
    { pid: INSTALLED_PLUGIN_IDS.disabled, word: "Crashed", tone: /tree-row-mark--error/ },
  ]) {
    const row = page.locator(id(`plugin-row-${pid}`));
    const on = `plugin-switch-on-${pid}`;
    await row.waitFor();
    await expect(page.locator(id(`plugin-marker-${pid}`))).toHaveText(word);
    await expect(page.locator(id(`plugin-marker-${pid}`))).toHaveClass(tone);
    // A schedule's Switch on: the same slot, the same reveal.
    await expect(page.locator(id(on))).toHaveClass(/connection-tree__connect/);
    await page.mouse.move(799, 599);
    await settle(page);
    expect(await opacity(on)).toBe("0");
    await row.hover();
    await settle(page);
    expect(await opacity(on)).toBe("1");
    await page
      .locator(id("sidebar"))
      .screenshot({ path: join(DIR, `plugins--off-hover--${word.toLowerCase()}.png`) });
    // Selected, the pointer away: still shown; the detail pill says the row's word.
    await row.click();
    await page.mouse.move(799, 599);
    await settle(page);
    expect(await opacity(on)).toBe("1");
    await expect(page.locator(id("plugin-detail-status"))).toHaveText(word);
    await expect(page.locator(id("plugin-action-enable"))).toHaveText("Switch on");
    await page.screenshot({ path: join(DIR, `plugins--off-detail--${word.toLowerCase()}.png`) });
  }
});

test("plugins: held back by a switch draws the one Blocked mark, not the Error mark (#8200)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await boot(page, { installedPlugins: true }, "plugins", "dark");
  const mark = (pid: string) => page.locator(id(`plugin-marker-${pid}`));
  // Native and frontend plugins held back by their switch: the automation
  // "Blocked" look, an amber "no" sign led by the same word.
  for (const pid of [INSTALLED_PLUGIN_IDS.nativeWaiting, INSTALLED_PLUGIN_IDS.frontendWaiting]) {
    await mark(pid).waitFor();
    await expect(mark(pid)).toHaveClass(/tree-row-mark--warning/);
    await expect(mark(pid)).toHaveAttribute("aria-label", /^Blocked · /);
    await expect(mark(pid).locator("svg.lucide-ban")).toHaveCount(1);
  }
  // The invalid plugin draws the one failure mark (#8206): it differs by glyph too.
  const invalid = mark(INSTALLED_PLUGIN_IDS.invalid);
  await expect(invalid).toHaveClass(/tree-row-mark--error/);
  await expect(invalid.locator("svg.lucide-ban")).toHaveCount(0);
  await expect(invalid.locator("svg[data-icon=failure]")).toHaveCount(1);
  await expect(invalid.locator("svg.lucide-triangle-alert")).toHaveCount(0);
  await page.mouse.move(799, 599);
  await settle(page);
  await page
    .locator(id("sidebar"))
    .screenshot({ path: join(DIR, "plugins--blocked-vs-error.png") });
});

/** The shared badge tone the detail pill draws for each row-mark tone (#9715). */
const BADGE_TONE = { error: "danger", warning: "warning" } as const;

test("plugins: the page says the row's state with the row's mark (#8227)", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await boot(page, { installedPlugins: true }, "plugins", "dark");
  const pill = page.locator(id("plugin-detail-status"));
  for (const { kind, word, tone, glyph, banner } of [
    {
      kind: "invalid",
      word: "Error",
      tone: "error",
      glyph: "svg[data-icon=failure]",
      banner: "plugin-detail-error-icon",
    },
    {
      kind: "nativeWaiting",
      word: "Blocked",
      tone: "warning",
      glyph: "svg.lucide-ban",
      banner: "plugin-detail-gate-wait-icon",
    },
    {
      kind: "disabled",
      word: "Crashed",
      // A crash is a failure (#8286).
      tone: "error",
      glyph: null,
      banner: "plugin-detail-disabled-reason-icon",
    },
  ] as const) {
    const pid = INSTALLED_PLUGIN_IDS[kind];
    const mark = page.locator(id(`plugin-marker-${pid}`));
    await mark.waitFor();
    await page.locator(id(`plugin-row-${pid}`)).click();
    await page.mouse.move(799, 599);
    await settle(page);
    // The row's tone and word on the pill…
    await expect(mark).toHaveClass(new RegExp(`tree-row-mark--${tone}`));
    // …as the shared badge's tone (#9715)…
    await expect(pill).toHaveClass(new RegExp(`ui-badge--${BADGE_TONE[tone]}`));
    await expect(pill).toHaveText(word);
    // …the row's glyph on the pill and the banner (Crashed: a word, and the octagon).
    if (glyph) {
      await expect(mark.locator(glyph)).toHaveCount(1);
      await expect(pill.locator(glyph)).toHaveCount(1);
      await expect(page.locator(id(banner)).locator(glyph)).toHaveCount(1);
    } else {
      await expect(pill.locator("svg")).toHaveCount(0);
      await expect(page.locator(id(banner)).locator("svg[data-icon=failure]")).toHaveCount(1);
    }
    await expect(
      page.locator(id("plugin-detail")).locator("svg.lucide-info, svg.lucide-circle-alert")
    ).toHaveCount(0);
    await page.screenshot({ path: join(DIR, `plugins--state-detail--${word.toLowerCase()}.png`) });
  }
});

test("plugins: a blocked, failed or crashed row says why under it at rest (#9055)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await boot(page, { installedPlugins: true }, "plugins", "dark");
  await sizeSidebarToMin(page);
  const line = (pid: string) => page.locator(id(`plugin-reason-${pid}`));
  // The shared reason line of agents, services and monitors, each with the
  // step that fixes it: the switch for a blocked one, Switch on for one
  // switched off after crashes (#9850), and the detail panel for a manifest no
  // retry can mend.
  const expected = [
    [
      INSTALLED_PLUGIN_IDS.nativeWaiting,
      "warning",
      "openSettings",
      /Native plugins are switched off/,
    ],
    [INSTALLED_PLUGIN_IDS.frontendWaiting, "warning", "openSettings", /Frontend \(JavaScript\)/],
    [INSTALLED_PLUGIN_IDS.disabled, "error", "switchOn", /Switched off after 3 crashes/],
    // Plain words, never the manifest's raw text (#9976).
    [INSTALLED_PLUGIN_IDS.invalid, "error", "details", /can't be switched on because/],
  ] as const;
  for (const [pid, tone, step, text] of expected) {
    await expect(line(pid)).toBeVisible();
    await expect(line(pid)).toHaveAttribute("data-state", tone);
    await expect(line(pid)).toHaveText(text);
    await expect(page.locator(id(`plugin-reason-step-${step}-${pid}`))).toBeVisible();
    // Under its own row, not beside it.
    const row = await page.locator(id(`plugin-row-${pid}`)).boundingBox();
    const box = await line(pid).boundingBox();
    expect(box!.y).toBeGreaterThanOrEqual(row!.y + row!.height - 1);
  }
  // A plugin that is on stays one line.
  await expect(line(INSTALLED_PLUGIN_IDS.active)).toHaveCount(0);
  await page.mouse.move(799, 599);
  await settle(page);
  await page.locator(id("sidebar")).screenshot({ path: join(DIR, "plugins--reason-lines.png") });
});

test("plugins: a crashed or switched-off plugin's reason and Switch on are in view at 800x600 (#9948)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  // Kubernetes Exec lists three platforms, three permissions with folders, a
  // connection policy and an update source: the page a real plugin fills.
  const kube = INSTALLED_PLUGINS.find((p) => p.manifest.id === INSTALLED_PLUGIN_IDS.active)!;
  const cases = [
    {
      name: "crashed",
      word: "Crashed",
      errorMessage: "Switched off after 3 crashes",
      reason: "Switched off after 3 crashes",
    },
    {
      name: "auto-disabled",
      word: "Off",
      errorMessage: "Disabled: it needs host API 1.3; update the plugin, then re-enable it",
      reason: "Switched off: it needs host API 1.3; update the plugin, then switch it on",
    },
    { name: "switched-off", word: "Off", errorMessage: undefined, reason: null },
  ] as const;
  for (const c of cases) {
    const scenario: VisualScenario = {
      installedPlugins: true,
      answers: {
        list_plugins: INSTALLED_PLUGINS.map((p) =>
          p === kube ? { ...p, state: "disabled", errorMessage: c.errorMessage } : p
        ),
      },
    };
    await boot(page, scenario, "plugins", "dark");
    await sizeSidebarToMin(page);
    await page.locator(id(`plugin-row-${INSTALLED_PLUGIN_IDS.active}`)).click();
    await page.mouse.move(799, 599);
    await settle(page);
    const detail = page.locator(id("plugin-detail"));
    await expect(page.locator(id("plugin-detail-status"))).toHaveText(c.word);
    // The page really is full: every reference section is there.
    await expect(detail.locator(id("plugin-detail-permissions"))).toBeVisible();
    await expect(detail.locator(id("plugin-detail-platforms"))).toBeAttached();
    const switchOn = page.locator(id("plugin-action-enable"));
    await expect(switchOn).toHaveText("Switch on");
    const inPanel = async (target: typeof switchOn) => {
      await expect(target).toBeInViewport({ ratio: 1 });
      const panel = (await detail.boundingBox())!;
      const box = (await target.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(panel.y + panel.height);
    };
    await inPanel(switchOn);
    const banner = page.locator(id("plugin-detail-disabled-reason"));
    if (c.reason) {
      await expect(banner).toContainText(c.reason);
      await inPanel(banner);
    } else {
      await expect(banner).toHaveCount(0);
    }
    // No scroll needed: the panel still sits at its top.
    expect(await detail.evaluate((el) => el.scrollTop)).toBe(0);
    // Platform rows name the platform; the triple is in the tooltip only.
    await expect(
      detail.locator(id("plugin-detail-platform-x86_64-unknown-linux-gnu"))
    ).not.toContainText("x86_64-unknown-linux-gnu");
    await page.screenshot({ path: join(DIR, `plugins--reason-in-view--${c.name}.png`) });
  }
  // The triple shows on the platform name's tooltip.
  const label = page.locator(id("plugin-detail-platform-label-x86_64-unknown-linux-gnu"));
  await label.scrollIntoViewIfNeeded();
  await label.hover();
  await expect(page.getByRole("tooltip")).toHaveText("x86_64-unknown-linux-gnu");
  await page.screenshot({ path: join(DIR, "plugins--platform-triple-tooltip.png") });
});
