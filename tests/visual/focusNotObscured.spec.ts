/**
 * Focus moving up stays clear of a pinned header (WCAG 2.4.11, #10273). Three
 * scroll areas pin a header with `position: sticky`: the Keyboard settings
 * search, the workspace editor's Add connection search and an opened
 * automation run's title row. Moving focus up (Shift+Tab, ArrowUp) scrolls the
 * focused control to the scroller's top edge; each step here asserts that the
 * focused control is not under the header. Run at 800x600 and 1280x800; shots
 * land in `test-results/screens/focus-not-obscured/`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const id = (testId: string) => `[data-testid="${testId}"]`;
const OUT = join(SCREENS, "focus-not-obscured");
const SIZES = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
] as const;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** The box of `target` (or the focused element) and of the pinned `head`. */
async function boxes(
  page: Page,
  head: Locator,
  target?: Locator
): Promise<{ top: number; bottom: number; headBottom: number; label: string }> {
  const headBox = (await head.boundingBox())!;
  const rect = target
    ? (await target.boundingBox())!
    : await page.evaluate(() => {
        const r = document.activeElement!.getBoundingClientRect();
        return { y: r.top, height: r.height };
      });
  const label = target
    ? ((await target.getAttribute("id")) ?? "")
    : await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        return `${el.tagName} ${el.getAttribute("data-testid") ?? el.textContent?.trim() ?? ""}`;
      });
  return {
    top: rect.y,
    bottom: rect.y + rect.height,
    headBottom: headBox.y + headBox.height,
    label,
  };
}

/** The control is wholly below the header: nothing of it is covered. */
function expectClear(b: { top: number; headBottom: number; label: string }, step: string): void {
  expect(b.top, `${step}: ${b.label} starts under the pinned header`).toBeGreaterThanOrEqual(
    b.headBottom - 0.5
  );
}

async function boot(page: Page, scenario: Record<string, unknown> = {}): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
}

async function shoot(page: Page, name: string): Promise<void> {
  await parkPointer(page);
  await settle(page);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
}

const run = (n: number, over: Record<string, unknown> = {}) => ({
  id: `run-${n}`,
  automationId: "deploy",
  automationName: `Deploy ${n}`,
  startedAt: "2026-10-01T12:00:00Z",
  endedAt: "2026-10-01T12:00:04Z",
  status: "completed",
  stepsCompleted: 1,
  total: 1,
  targetLabel: "Build Box",
  origin: "manual",
  ...over,
});

for (const size of SIZES) {
  const tag = `${size.width}x${size.height}`;

  test(`Settings > Keyboard: Shift+Tab up the table stays below the search (${tag}, #10273)`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await boot(page);
    await page.evaluate(() => {
      void window.__visual.store.getState().openSettingsTab();
    });
    const panel = page.locator(".settings-panel:not(.settings-panel--hidden)");
    await panel.waitFor();
    await panel.locator(id("settings-nav-keyboard")).click();
    const bar = panel.locator(id("keyboard-settings-search-bar"));
    await bar.waitFor();
    const table = panel.locator(".keyboard-settings__table").last();
    const last = table.locator("button:not([disabled])").last();
    await last.scrollIntoViewIfNeeded();
    await last.focus();
    await settle(page);
    for (let i = 1; i <= 24; i++) {
      await page.keyboard.press("Shift+Tab");
      await settle(page);
      expectClear(await boxes(page, bar), `Shift+Tab ${i}`);
    }
    await shoot(page, `keyboard-shift-tab-${tag}`);
  });

  test(`workspace editor > Add connection: ArrowUp stays below the search (${tag}, #10273)`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const extraConnections = Array.from({ length: 30 }, (_, k) => ({
      id: `many-${k}`,
      name: `host-${String(k).padStart(2, "0")}`,
      config: { type: "ssh", config: { host: `host${k}.example.com` } },
    }));
    await boot(page, { populated: true, extraConnections });
    await page.evaluate(() => window.__visual.store.getState().openWorkspaceEditorTab(null));
    await page.locator(id("layout-designer")).waitFor();
    await page.locator(id("layout-leaf-add-tab-0")).click();
    const picker = page.locator(id("connection-picker"));
    await picker.waitFor();
    const search = picker.locator(".connection-picker__search");
    const input = picker.locator(`input${id("connection-picker-search")}`);
    await input.focus();
    await page.keyboard.press("End");
    await settle(page);
    const active = async () =>
      picker.locator(`[id="${await input.getAttribute("aria-activedescendant")}"]`);
    for (let i = 1; i <= 15; i++) {
      await page.keyboard.press("ArrowUp");
      await settle(page);
      expectClear(await boxes(page, search, await active()), `ArrowUp ${i}`);
    }
    await shoot(page, `picker-arrow-up-${tag}`);
  });

  test(`Automations > History: Shift+Tab up an opened run stays below its title row (${tag}, #10273)`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const runs = Array.from({ length: 30 }, (_, k) =>
      run(k, {
        status: "failed",
        stepsCompleted: 0,
        failedStepIndex: 0,
        failure: { kind: "invalidPattern", pattern: "([a-z]+" },
      })
    );
    await page.clock.setFixedTime("2026-10-01T18:00:00Z");
    await boot(page, {
      populated: true,
      automationData: {
        automations: [
          {
            id: "deploy",
            name: "Deploy",
            tags: [],
            steps: [{ kind: "send-command", command: "make" }],
            triggers: [],
            createdAt: "2026-09-01T12:00:00Z",
            updatedAt: "2026-09-01T12:00:00Z",
          },
        ],
        runs,
        schedules: { paused: false, schedules: [] },
      },
    });
    await page.evaluate(async () => {
      const state = window.__visual.store.getState() as unknown as {
        sidebarView: string;
        setSidebarView: (v: string) => void;
        loadAutomations: () => Promise<void>;
        loadAutomationRuns: () => Promise<void>;
        loadSchedules: () => Promise<void>;
      };
      if (state.sidebarView !== "automations") state.setSidebarView("automations");
      await Promise.all([
        state.loadAutomations(),
        state.loadAutomationRuns(),
        state.loadSchedules(),
      ]);
    });
    await page.locator(id("automation-history-toggle")).click();
    const list = page.locator(id("automation-history-list"));
    await list.waitFor();
    await page.locator(id("automation-run-toggle-run-3")).click();
    const details = page.locator(id("automation-run-details-run-3"));
    await details.waitFor();
    const buttons = details.locator("button:not([disabled])");
    const count = await buttons.count();
    expect(count).toBeGreaterThan(1);
    // Scroll the list so the opened run's title row is pinned over its first
    // button, then focus the last button and move up through the rest.
    const scrolled = await list.evaluate(
      (el, first) => {
        const firstButton = el.querySelector<HTMLElement>(first)!;
        const listTop = el.getBoundingClientRect().top;
        el.scrollTop += firstButton.getBoundingClientRect().top - listTop;
        return el.scrollTop;
      },
      `${id("automation-run-details-run-3")} button:not([disabled])`
    );
    // The list scrolls: the title row is pinned over the details.
    expect(scrolled).toBeGreaterThan(0);
    await buttons.last().evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
    await settle(page);
    const head = page.locator(id("automation-run-toggle-run-3"));
    for (let i = 1; i < count; i++) {
      await page.keyboard.press("Shift+Tab");
      await settle(page);
      expectClear(await boxes(page, head), `Shift+Tab ${i}`);
    }
    await shoot(page, `history-shift-tab-${tag}`);
  });
}
