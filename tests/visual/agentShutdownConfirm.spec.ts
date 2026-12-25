/**
 * #7123: an agent's teardown actions say what they do. The "…" menu reads
 * "Disconnect" (with "Only this termiHub disconnects; the agent keeps
 * running.") and "Shut down agent…" (with "Stops the agent on the host.",
 * #8522), last in the menu's work part, and Shut down asks first: the agent
 * stops on the host, then the counts of what really happens: the tunnels and
 * services that stop, and the background sessions that keep running. 1280x800, dark and light. Screenshots land in
 * screens/agent-shutdown-confirm/ for review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "agent-shutdown-confirm");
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
    window.__VISUAL_SCENARIO__ = { populated: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(
    ({ t, agent }) => {
      const api = window.__visual.store as unknown as {
        getState(): { sidebarView: string; setSidebarView(view: string): void };
        setState(partial: unknown): void;
      };
      if (api.getState().sidebarView !== "connections")
        api.getState().setSidebarView("connections");
      const running = (def: string) => ({
        connectionId: `${agent}:${def}`,
        sessionId: `s-${def}`,
        state: "running",
        attachedTabIds: [],
      });
      // Three background sessions run on the agent.
      api.setState({
        persistentSessions: {
          [`${agent}:build`]: running("build"),
          [`${agent}:logs`]: running("logs"),
          [`${agent}:tmux`]: running("tmux"),
        },
      });
      window.__visual.applyTheme(t);
    },
    { t: theme, agent: AGENT }
  );
  await page.locator(id(`agent-more-${AGENT}`)).waitFor({ state: "attached" });
  await settle(page);
}

for (const theme of ["dark", "light"]) {
  test(`the … menu and the shared Shut down confirm (${theme}, #7123)`, async ({ page }) => {
    await boot(page, theme);

    // The row's actions show on hover or focus; open the menu from the keyboard.
    await page.locator(id(`agent-more-${AGENT}`)).focus();
    await page.keyboard.press("Enter");
    const menu = page.locator(id(`agent-more-menu-${AGENT}`));
    await expect(menu).toBeVisible();
    await expect(page.locator(id(`agent-disconnect-${AGENT}`))).toHaveText(
      "DisconnectOnly this termiHub disconnects; the agent keeps running."
    );
    await expect(page.locator(id(`agent-shutdown-${AGENT}`))).toHaveText(
      "Shut down agent…Stops the agent on the host."
    );
    // The work leads; Disconnect and Shut down follow it (#8522).
    const items = await menu
      .locator('[role="menuitem"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid") ?? ""));
    const at = (name: string) => items.findIndex((t) => t.startsWith(`agent-${name}-`));
    expect(at("new-shell")).toBe(0);
    expect(at("new-shell")).toBeLessThan(at("disconnect"));
    expect(at("disconnect")).toBe(at("shutdown") - 1);
    await expect(menu).not.toContainText("(");
    await settle(page);
    await page.screenshot({ path: join(DIR, `menu-${theme}.png`) });

    await page.locator(id(`agent-shutdown-${AGENT}`)).click();
    const dialog = page.locator(id("confirm-agent-shutdown-dialog"));
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Shut down the agent on");
    await expect(dialog).toContainText("This stops the agent on the host.");
    await expect(dialog).toContainText(
      "3 background sessions keep running and reattach when you connect again."
    );
    await expect(dialog).not.toContainText("stopped");
    await expect(page.locator(id("confirm-dialog-confirm"))).toHaveText("Shut down");
    // #8214: a danger confirm draws the failure glyph, a warn one the triangle, so
    // the two differ by more than their tint.
    const titleIcon = dialog.locator(".ui-confirm__title-icon--danger");
    await expect(titleIcon.locator("svg.lucide-octagon-x")).toHaveCount(1);
    await expect(titleIcon.locator("svg.lucide-triangle-alert")).toHaveCount(0);
    await settle(page);
    await page.screenshot({ path: join(DIR, `confirm-${theme}.png`) });

    await page.locator(id("confirm-dialog-cancel")).click();
    await expect(dialog).toHaveCount(0);
  });
}
