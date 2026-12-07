/**
 * #6591: an agent whose connect failed says why in a terminal tab's words,
 * with the tab's next steps. A timeout reads "Timed out connecting to …" with
 * Edit connection; an SSH agent that is not ready reads "SSH agent not ready."
 * with Copy start command, and its Show error dialog carries the start command
 * to copy and Edit connection. 800x600 and 1280x800, dark and light.
 * Screenshots and `index.json` land in screens/agent-failures/ for review.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "agent-failures");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;

const STATES = {
  rows: "Why did these agents not connect, and what do I do about it?",
  "agent-not-ready":
    "The SSH agent was not ready: the full error, the start command to copy, Edit connection.",
} as const;
type State = keyof typeof STATES;

const ERRORS = {
  "agent-edge": "[thub-code:timeout] Connection timed out after 10s",
  "agent-down":
    "[thub-code:agent_auth_failed] SSH agent connect failed: No such file or directory (os error 2)",
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((agentErrors) => {
    window.__VISUAL_SCENARIO__ = { populated: true, agentErrors };
  }, ERRORS);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => {
    const store = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (store.sidebarView !== "connections") store.setSidebarView("connections");
    window.__visual.applyTheme(t);
  }, theme);
  await page.locator(id("agent-reason-agent-down")).waitFor();
  await settle(page);
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: WINDOWS.flatMap((w) =>
          THEMES.map((theme) => `${name}--${w.width}x${w.height}--${theme}.png`)
        ),
      })),
      null,
      2
    )}\n`
  );
});

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of THEMES) {
    test.describe(`agent failures at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shot(page: Page, state: State, root: string): Promise<void> {
        await settle(page);
        await page.screenshot({ path: join(DIR, `${state}--${size}--${theme}.png`) });
        const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
        expect.soft(issues, state).toEqual([]);
      }

      test("rows", async ({ page }) => {
        await boot(page, theme);
        await expect(page.locator(id("agent-reason-agent-edge"))).toContainText(
          "Timed out connecting to agent-edge.example.com."
        );
        await expect(page.locator(id("agent-reason-step-edit-agent-edge"))).toBeVisible();
        await expect(page.locator(id("agent-reason-agent-down"))).toContainText(
          "SSH agent not ready."
        );
        await expect(page.locator(id("agent-reason-step-copy-command-agent-down"))).toHaveText(
          "Copy start command"
        );
        await shot(page, "rows", id("sidebar"));
      });

      test("agent-not-ready", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("agent-reason-step-details-agent-down")).click();
        await expect(page.locator(id("connection-error-title"))).toHaveText("SSH agent not ready");
        await expect(page.locator(id("connection-error-copy-command"))).toBeVisible();
        await expect(page.locator(id("connection-error-edit"))).toBeVisible();
        await shot(page, "agent-not-ready", '[role="dialog"]');
      });
    });
  }
}
