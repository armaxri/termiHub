/**
 * #7125: a reconnecting agent row offers Stop reconnecting as its hover action
 * (the shared row's, #8251), with its one busy mark after the name, names the
 * cause of the drop on its line ("Connection timed out — reconnecting…"), and
 * its context menu offers only Stop reconnecting, Edit and Delete: none of the
 * actions the backend refuses while the link is down. 1280x800, dark and
 * light. Screenshots land in screens/agent-reconnecting-row/ for review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { SCREENS } from "./surfaces";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "agent-reconnecting-row");
const AGENT = "agent-lab";
const id = (testId: string) => `[data-testid="${testId}"]`;

test.use({ viewport: { width: 1280, height: 800 } });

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
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true, agentReconnecting: ["agent-lab"] };
  });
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
  await page.locator(id(`agent-stop-reconnecting-${AGENT}`)).waitFor();
  // The backend's reconnecting event carries the cause of the drop.
  await page.evaluate(async (agent) => {
    const path = "/app/src/store/agentReconnectCause.ts";
    const causes = (await import(/* @vite-ignore */ path)) as {
      recordAgentReconnectCause(id: string, state: string, error?: string): void;
    };
    causes.recordAgentReconnectCause(
      agent,
      "reconnecting",
      "[thub-code:timeout] Connection timed out after 10s"
    );
  }, AGENT);
  await settle(page);
}

for (const theme of ["dark", "light"]) {
  test(`a reconnecting agent row and its menu (${theme}, #7125)`, async ({ page }) => {
    await boot(page, theme);

    await expect(page.locator(id(`agent-stop-reconnecting-${AGENT}`))).toHaveAttribute(
      "aria-label",
      "Stop reconnecting"
    );
    await expect(page.locator(id(`agent-reconnecting-line-${AGENT}`))).toHaveText(
      "Connection timed out — reconnecting…"
    );
    await expect(page.locator(id(`agent-state-${AGENT}`))).toHaveAttribute("data-mark", "busy");
    // The shared row reveals its action on hover (#8251).
    await page.locator(id(`agent-row-${AGENT}`)).hover();
    await page.locator(id(`agent-stop-reconnecting-${AGENT}`)).hover();
    await settle(page);
    await page.screenshot({ path: join(DIR, `row-${theme}.png`) });
    await parkPointer(page);

    await page.locator(id(`agent-header-${AGENT}`)).click({ button: "right" });
    await expect(page.locator(id("context-agent-stop-reconnecting"))).toHaveText(
      "Stop reconnecting"
    );
    await expect(page.locator(id("context-agent-edit"))).toBeVisible();
    await expect(page.locator(id("context-agent-delete"))).toBeVisible();
    for (const hidden of [
      "context-agent-shutdown",
      "context-agent-running-sessions",
      "context-agent-refresh",
      "context-agent-new-shell",
      "context-agent-update",
    ]) {
      await expect(page.locator(id(hidden))).toHaveCount(0);
    }
    await settle(page);
    await page.screenshot({ path: join(DIR, `menu-${theme}.png`) });
  });
}
