/**
 * #9386: an agent's placeholder tab rests on the shared connect-failure screen.
 * An offline agent says why in its row's words ("Host unreachable: …") with
 * Retry, Edit remote agent and Close tab; a connected agent without the tab's
 * connection says "Connection not found" with no Retry; a gone agent says
 * "Agent not found". The tab strip draws the failed mark beside the
 * connection icon, named with why. 800x600 and 1280x800, dark and light.
 * Shots land in `test-results/screens/agent-error-tab/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "agent-error-tab");
const id = (testId: string) => `[data-testid="${testId}"]`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot the populated harness: agent-down is offline (unreachable), agent-lab connected. */
async function boot(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
}

/** Open a placeholder tab for `agentId`, as a workspace launch does. Returns its id. */
async function openPlaceholder(
  page: Page,
  agentId: string,
  agentName: string,
  definitionName: string
): Promise<string> {
  return page.evaluate(
    ({ agentId, agentName, definitionName }) => {
      const store = window.__visual.store as unknown as {
        getState(): {
          addTab(title: string, type: string, config: unknown, opts: unknown): string;
          tabContent: Record<string, Record<string, unknown>>;
        };
        setState(patch: Record<string, unknown>): void;
      };
      const tabId = store
        .getState()
        .addTab(
          definitionName,
          "remote-session",
          { type: "remote-session", config: {} },
          { contentType: "agent-error" }
        );
      const tabContent = store.getState().tabContent;
      store.setState({
        tabContent: {
          ...tabContent,
          [tabId]: {
            ...tabContent[tabId],
            agentErrorMeta: {
              agentId,
              agentName,
              definitionId: "def-missing",
              definitionName,
              error: `Agent “${agentName}” is not connected.`,
            },
          },
        },
      });
      return tabId;
    },
    { agentId, agentName, definitionName }
  );
}

/** Shoot the tab strip and the tab's screen in both themes. */
async function shoot(page: Page, tabId: string, name: string, size: string): Promise<void> {
  const screen = page.locator(id("agent-error-tab")).filter({ visible: true });
  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await screen.screenshot({ path: join(DIR, `${name}-${size}-${theme}.png`) });
    await page
      .locator(id(`tab-${tabId}`))
      .screenshot({ path: join(DIR, `${name}-tab-${size}-${theme}.png`) });
  }
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`an offline agent's tab says why, with Retry (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await boot(page);
    const tabId = await openPlaceholder(
      page,
      "agent-down",
      "Build server behind the VPN",
      "Deploy shell"
    );
    const screen = page.locator(id("agent-error-screen"));
    await expect(screen).toBeVisible();
    await expect(screen.locator(id("agent-error-cause"))).toContainText(
      "Host unreachable: agent-down.example.com."
    );
    await expect(screen.locator(id("agent-error-reconnect-btn"))).toBeVisible();
    await expect(screen.locator(id("agent-error-edit-btn"))).toHaveText("Edit remote agent");
    await expect(screen.locator(id("agent-error-close-btn"))).toBeVisible();
    await expect(screen.locator(id("terminal-connection-error-details"))).toBeVisible();
    const mark = page.locator(id(`tab-state-dot-${tabId}`));
    await expect(mark).toHaveClass(/tab__state-dot--failed/);
    await expect(mark).toHaveAttribute(
      "aria-label",
      "Connection failed. Host unreachable: agent-down.example.com."
    );
    await shoot(page, tabId, "offline", size);
  });

  test(`a missing connection's tab has no Retry (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await boot(page);
    const tabId = await openPlaceholder(
      page,
      "agent-lab",
      "Raspberry Pi in the lab behind the office firewall",
      "Serial console"
    );
    const screen = page.locator(id("agent-error-screen"));
    await expect(screen).toContainText("Connection not found");
    await expect(screen.locator(id("agent-error-cause"))).toHaveText(
      "Connection “Serial console” was not found on agent “Raspberry Pi in the lab behind the office firewall”."
    );
    await expect(screen.locator(id("agent-error-reconnect-btn"))).toHaveCount(0);
    await expect(page.locator(id(`tab-state-dot-${tabId}`))).toHaveClass(/tab__state-dot--failed/);
    await shoot(page, tabId, "missing-definition", size);
  });

  test(`a gone agent's tab says it was not found (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await boot(page);
    const tabId = await openPlaceholder(page, "agent-gone", "Old build box", "Deploy shell");
    const screen = page.locator(id("agent-error-screen"));
    await expect(screen).toContainText("Agent not found");
    await expect(screen.locator(id("agent-error-reconnect-btn"))).toHaveCount(0);
    await shoot(page, tabId, "agent-missing", size);
  });
}
