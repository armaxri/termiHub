/**
 * #8062: an automation that waits for the user shows one colour in the wait
 * bar, in its sidebar row and on its tab's badge, in every theme, the high
 * contrast ones too. The tab's badge was violet while the others were amber.
 *
 * The shots land in `test-results/screens/automation-waiting-tone/`, with
 * `index.json`: what the user wants to know in each.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "automation-waiting-tone");
const VIEWPORT = { width: 1280, height: 800 };
const THEMES = ["dark", "light", "high-contrast-dark", "high-contrast-light"];
const STATE = "automation--waiting";
const SITUATION =
  "An automation waits for you to type a password: which tab is it in, and is that the run the bar and the sidebar talk about?";
const id = (testId: string) => `[data-testid="${testId}"]`;

/** One automation that stops at a wait for the user. */
const AUTOMATION = {
  id: "password",
  name: "Restart the web server",
  tags: [],
  triggers: [],
  createdAt: "2026-10-01T12:00:00Z",
  updatedAt: "2026-09-01T12:00:00Z",
  steps: [
    { kind: "send-command", command: "sudo systemctl restart nginx" },
    { kind: "wait-for-user", message: "Type your password" },
    { kind: "send-command", command: "systemctl status nginx" },
  ],
};

/** The store actions the state is set up with. */
interface ToneState {
  sidebarView: string;
  setSidebarView(view: string): void;
  loadAutomations(): Promise<void>;
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** The colour `--run-tone` resolves to on the first element `selector` finds. */
async function tone(page: Page, selector: string): Promise<string> {
  return page
    .locator(selector)
    .first()
    .evaluate((el) => getComputedStyle(el).getPropertyValue("--run-tone").trim());
}

/** The painted colour of the first element `selector` finds. */
async function colour(page: Page, selector: string): Promise<string> {
  return page
    .locator(selector)
    .first()
    .evaluate((el) => getComputedStyle(el).color);
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      [
        {
          name: STATE,
          situation: SITUATION,
          screenshots: THEMES.map(
            (theme) => `${STATE}--${VIEWPORT.width}x${VIEWPORT.height}--${theme}.png`
          ),
        },
      ],
      null,
      2
    )}\n`
  );
});

for (const theme of THEMES) {
  test(`a waiting automation has one colour in bar, sidebar and tab (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORT);
    await page.addInitScript((automation) => {
      window.__VISUAL_SCENARIO__ = {
        populated: true,
        terminal: true,
        automationData: {
          automations: [automation],
          runs: [],
          schedules: { paused: false, schedules: [] },
        },
      };
    }, AUTOMATION);
    await page.goto("/tests/visual/harness/index.html");
    await page.waitForFunction(() => window.__visual !== undefined);
    await page.locator(id("sidebar")).waitFor();
    await page.evaluate(async (t) => {
      const state = window.__visual.store.getState() as unknown as ToneState;
      if (state.sidebarView !== "automations") state.setSidebarView("automations");
      await state.loadAutomations();
      window.__visual.applyTheme(t);
    }, theme);
    await page.locator(id("automation-sidebar")).waitFor();
    if ((await page.locator("[data-testid^='tab-close-']").count()) === 0) {
      await page.locator(id("terminal-view-new-terminal")).click();
    }
    await page.locator(".xterm").last().waitFor();

    // Run shows on the pointed-at row, as Connect does (#8097).
    await page.locator(id("automation-row-password")).hover();
    await page.locator(id("automation-start-password")).click();
    await expect(page.locator(id("automation-running-password"))).toHaveAttribute(
      "aria-label",
      "Waiting for you"
    );
    const badge = "[data-testid^='tab-automation-badge-']";
    await expect(page.locator(badge)).toHaveAttribute("aria-label", /waits for you/);
    await page.locator(id("automation-waits")).waitFor();
    await parkPointer(page);
    await settle(page);

    // One tone, resolved from the one map, on all three.
    const bar = await tone(page, id("automation-waits"));
    const sidebar = await tone(page, id("automation-running-password"));
    const tab = await tone(page, badge);
    expect(bar).not.toEqual("");
    expect(sidebar).toEqual(bar);
    expect(tab).toEqual(bar);
    // And it is what the badge and the marker paint.
    expect(await colour(page, badge)).toEqual(
      await colour(page, id("automation-running-password"))
    );

    const path = join(DIR, `${STATE}--${VIEWPORT.width}x${VIEWPORT.height}--${theme}.png`);
    await page.screenshot({ path });
    await test.info().attach(`${STATE} (${theme})`, { path, contentType: "image/png" });
  });
}
