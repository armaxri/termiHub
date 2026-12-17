/**
 * One reorder look (#7906), in the rendered app: a connection dragged onto a
 * sibling and an automation dragged onto another show the same drop line (a
 * solid accent line at the top of the row it lands on) and dim the dragged
 * row the same way, because both come from the shared `.ui-row--reorder-over`
 * / `.ui-row--dragging` in `ui/row.css`. Dropping the automation stores the
 * new order. Screenshots of both drags land in screens/list-reorder/ side by
 * side for human review, in the dark and light themes.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const CONNECTIONS = ["ro-web01", "ro-web02", "ro-db01"];
const SCENARIO: VisualScenario = {
  populated: true,
  extraConnections: CONNECTIONS.map((id) => ({
    id,
    name: id.slice("ro-".length),
    folderId: null,
    config: { type: "local", config: { shell: "bash" } },
  })),
};
const id = (testId: string) => `[data-testid="${testId}"]`;

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Press on `from`, move past the 8px activation distance, then onto `to`'s lower half. */
async function dragOver(page: Page, from: Locator, to: Locator): Promise<void> {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  const grabY = a.y + a.height / 2;
  await page.mouse.move(a.x + 24, grabY);
  await page.mouse.down();
  await page.mouse.move(a.x + 24, grabY + 12, { steps: 4 });
  await page.mouse.move(b.x + 24, b.y + b.height - 3, { steps: 12 });
  await settle(page);
}

/** The drop line, the dimming and the drag preview, as the browser draws them. */
async function reorderLook(page: Page, over: Locator, dragged: Locator) {
  const preview = page.locator(".ui-drag-preview");
  return {
    preview: await preview.evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.borderTopColor, s.borderRadius, s.boxShadow, s.fontSize];
    }),
    line: await over.evaluate((el) => getComputedStyle(el).boxShadow),
    tint: await over.evaluate((el) => getComputedStyle(el).backgroundColor),
    dimmed: await dragged.evaluate((el) => getComputedStyle(el).opacity),
  };
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id(`connection-item-${CONNECTIONS[0]}`)).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

async function showAutomations(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== "automations") state.setSidebarView("automations");
  });
  await page.locator(id("automation-item-wf-1")).waitFor();
  await settle(page);
}

for (const theme of ["dark", "light"] as const) {
  test(`connections and automations show one drop line (${theme})`, async ({ page }, testInfo) => {
    await boot(page, theme);

    // Connections: web01 dragged onto db01, a sibling in the same folder.
    const connFrom = page.locator(id(`connection-item-${CONNECTIONS[0]}`));
    const connOver = page.locator(id(`connection-item-${CONNECTIONS[2]}`));
    await dragOver(page, connFrom, connOver);
    await expect(connOver).toHaveClass(/ui-row--reorder-over/);
    await expect(connFrom).toHaveClass(/ui-row--dragging/);
    await expect(page.locator(".ui-drag-preview")).toContainText("web01");
    const connLook = await reorderLook(page, connOver, connFrom);
    const connFile = join(SCREENS, "list-reorder", `connections-${theme}.png`);
    await page.screenshot({ path: connFile, animations: "disabled" });
    await testInfo.attach(`connection drop line (${theme})`, {
      path: connFile,
      contentType: "image/png",
    });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await settle(page);

    // Automations: the first row dragged onto the third.
    await showAutomations(page);
    const autoFrom = page.locator(id("automation-item-m-1"));
    const autoOver = page.locator(id("automation-item-wf-2"));
    await dragOver(page, autoFrom, autoOver);
    await expect(autoOver).toHaveClass(/ui-row--reorder-over/);
    await expect(autoFrom).toHaveClass(/ui-row--dragging/);
    await expect(page.locator(id("automation-drag-preview"))).toContainText("Deploy staging");
    const autoLook = await reorderLook(page, autoOver, autoFrom);
    const autoFile = join(SCREENS, "list-reorder", `automations-${theme}.png`);
    await page.screenshot({ path: autoFile, animations: "disabled" });
    await testInfo.attach(`automation drop line (${theme})`, {
      path: autoFile,
      contentType: "image/png",
    });

    // The same look, drawn by the same rule.
    expect(autoLook).toEqual(connLook);
    expect(autoLook.line).toMatch(/inset/);
    expect(autoLook.dimmed).toBe("0.4");

    await page.mouse.up();
    const invoked = await page.evaluate(() => window.__VISUAL_INVOKED__ ?? []);
    expect(invoked).toContain("reorder_automations");
    // Dropped: the automation took the target's place.
    const order = () =>
      page
        .locator("[data-testid^=automation-item-]")
        .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-testid")));
    await expect
      .poll(async () => {
        const ids = await order();
        return ids.indexOf("automation-item-m-1") > ids.indexOf("automation-item-wf-2");
      })
      .toBe(true);
  });
}
