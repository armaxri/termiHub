/**
 * Shared steps of the capture specs of #6648 (connectionEditorTypes,
 * agentSetup, fileBrowserList): boot the harness with a scenario and theme,
 * call store actions, and shoot one audited surface into a capture folder
 * whose `index.json` says what situation each shot shows. This module must not
 * register tests.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout, type LayoutIssue } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();

/** The default window and the app's minimum window. */
export const CAPTURE_WINDOWS = [
  { width: 1280, height: 800 },
  { width: 800, height: 600 },
] as const;

export const CAPTURE_THEMES = ["dark", "light"] as const;

export type CaptureWindow = (typeof CAPTURE_WINDOWS)[number];

/** `data-testid` selector. */
export const id = (testId: string) => `[data-testid="${testId}"]`;

/** Wait for React to commit and the browser to lay out the change. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await page.waitForTimeout(150);
}

/** Load the harness with a scenario and theme, and wait until the shell is up. */
export async function boot(page: Page, scenario: VisualScenario, theme: string): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

/** Call an app-store action by name and return what it returned. */
export async function store(page: Page, action: string, ...args: unknown[]): Promise<unknown> {
  return page.evaluate(
    ([name, rest]) => window.__visual.store.getState()[name as string](...(rest as unknown[])),
    [action, args] as const
  );
}

/** Show a sidebar view. `setSidebarView` on the current view would collapse it. */
export async function showSidebar(page: Page, view: string): Promise<void> {
  await page.evaluate((v) => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== v || state.sidebarCollapsed) state.setSidebarView(v);
  }, view);
  await page.locator(id("sidebar")).waitFor();
}

/**
 * Click a status-bar item the way a user reaches it (#6390, #6415): in the bar
 * when it has room, otherwise behind "N more", whose popover is opened first.
 * Which items collapse depends on the window and the font's metrics, so a spec
 * must not assume an item is in the bar. Retries while the bar is still laying out.
 */
export async function clickStatusItem(page: Page, testId: string): Promise<void> {
  const item = page.locator(id(testId));
  const panel = page.locator(id("status-bar-overflow-panel"));
  await expect(async () => {
    if (!(await item.isVisible())) {
      const collapsed = await item.evaluate(
        (el) => el.closest('[data-testid="status-bar-overflow-panel"]') !== null
      );
      if (!collapsed) throw new Error(`${testId} is neither in the bar nor behind "N more"`);
      if ((await panel.getAttribute("data-open")) !== "true") {
        await page.locator(id("status-bar-overflow")).click({ timeout: 2_000 });
      }
      await expect(panel).toHaveAttribute("data-open", "true", { timeout: 2_000 });
    }
    await item.click({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}

/** Move the pointer to the window's corner so nothing shows a hover state. */
export async function restPointer(page: Page): Promise<void> {
  const size = page.viewportSize() ?? { width: 800, height: 600 };
  await page.mouse.move(size.width - 1, size.height - 1, { steps: 4 });
}

/**
 * Fail when a failure toast shows (#10048). A shot that is not about a failure
 * must not carry one: it is usually a gap in the harness mock, and it draws the
 * reviewer's eye away from the surface under review. The message names the toast.
 */
export async function expectNoFailureToast(page: Page): Promise<void> {
  const failures = page.locator('[data-sonner-toast][data-type="error"]');
  expect(await failures.allTextContents(), "failure toasts in the shot").toEqual([]);
}

/**
 * A layout finding a surface shows on purpose, with the reason: `shoot` drops
 * issues of this kind whose `where — detail` matches.
 */
export interface ByDesign {
  kind: LayoutIssue["kind"];
  match: RegExp;
  why: string;
}

/**
 * One capture folder under `screens/`: `beforeAll` writes its `index.json`
 * (each state's situation and screenshot names), `shoot` audits and
 * screenshots one state as `<state>--<window>--<theme>.png`.
 */
export class CaptureSet<State extends string> {
  readonly dir: string;

  constructor(
    folder: string,
    private readonly states: Record<State, string>
  ) {
    this.dir = join(SCREENS, folder);
  }

  /** Write `index.json`, so a reviewer knows what each shot is meant to show. */
  writeIndex(): void {
    mkdirSync(this.dir, { recursive: true });
    const entries = Object.entries<string>(this.states).map(([name, situation]) => ({
      name,
      situation,
      screenshots: CAPTURE_WINDOWS.flatMap((w) =>
        CAPTURE_THEMES.map((theme) => `${name}--${w.width}x${w.height}--${theme}.png`)
      ),
    }));
    writeFileSync(join(this.dir, "index.json"), `${JSON.stringify(entries, null, 2)}\n`);
  }

  /**
   * Audit `root` for layout problems (soft), then screenshot the window.
   * `byDesign` names findings the surface shows on purpose.
   */
  async shoot(
    page: Page,
    state: State,
    win: CaptureWindow,
    theme: string,
    root: string,
    byDesign: ByDesign[] = []
  ): Promise<void> {
    await settle(page);
    const found = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
    const issues = found.filter(
      (issue) =>
        !byDesign.some(
          (d) => d.kind === issue.kind && d.match.test(`${issue.where} — ${issue.detail}`)
        )
    );
    expect.soft(issues, `${state} at ${win.width}x${win.height}, ${theme}`).toEqual([]);
    const path = join(this.dir, `${state}--${win.width}x${win.height}--${theme}.png`);
    await page.screenshot({ path });
    await test.info().attach(`${state} (${win.width}x${win.height}, ${theme})`, {
      path,
      contentType: "image/png",
    });
  }
}
