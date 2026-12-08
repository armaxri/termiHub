/**
 * A tooltip never takes a click meant for what lies under it (#6983).
 *
 * The automation rows' "…" buttons line up one under the other (#6723), and
 * their "More actions" tooltip shows above the button. A tooltip left showing
 * on one row's "…" (focus went back to it after its menu closed) then lay over
 * the "…" of the row above. #6711 made the tooltip content click-through, but
 * Radix wraps it in a same-size positioning <div> that still took the click,
 * so the row above's menu never opened.
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const id = (testId: string) => `[data-testid="${testId}"]`;

interface AutomationsState {
  sidebarView: string;
  setSidebarView(view: string): void;
  loadAutomations(): Promise<void>;
}

async function boot(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __VISUAL_SCENARIO__: unknown }).__VISUAL_SCENARIO__ = {
      populated: true,
    };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(async () => {
    const state = window.__visual.store.getState() as unknown as AutomationsState;
    if (state.sidebarView !== "automations") state.setSidebarView("automations");
    await state.loadAutomations();
  });
  await page.locator(id("automation-sidebar")).waitFor();
}

/** Whether the topmost element at `at` is `el` or inside it. */
async function hits(el: Locator, at: { x: number; y: number }): Promise<boolean> {
  return el.evaluate((node, p) => {
    const top = document.elementFromPoint(p.x, p.y);
    return top !== null && node.contains(top);
  }, at);
}

test('a showing tooltip never takes the click meant for the row above\'s "…" (#6983)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await boot(page);
  // Two neighbouring rows: the tooltip of the lower one's "…" shows above it.
  const rows = page.locator("[data-testid^='automation-item-']");
  await expect(rows.nth(1)).toBeVisible();
  const ids = await rows.evaluateAll((els) =>
    els.slice(0, 2).map((el) => el.getAttribute("data-testid")!.replace("automation-item-", ""))
  );
  const above = page.locator(id(`automation-more-${ids[0]}`));
  const below = page.locator(id(`automation-more-${ids[1]}`));

  // Point at the lower row's "…" and keep its tooltip up with the focus, as
  // after its menu closed and the focus went back to it.
  await page.locator(id(`automation-item-${ids[1]}`)).hover();
  await below.hover();
  await below.focus();
  const tooltip = page.locator(".ui-tooltip__content", { hasText: "More actions" });
  await expect(tooltip).toBeVisible();

  // The setup only proves something if the tooltip's box lies over the "…"
  // above: aim at the middle of where they overlap.
  const wrapper = page.locator("[data-radix-popper-content-wrapper]", { has: tooltip });
  const [a, w] = [(await above.boundingBox())!, (await wrapper.boundingBox())!];
  const left = Math.max(a.x, w.x);
  const right = Math.min(a.x + a.width, w.x + w.width);
  const top = Math.max(a.y, w.y);
  const bottom = Math.min(a.y + a.height, w.y + w.height);
  expect(right - left, 'the tooltip overlaps the "…" above').toBeGreaterThan(2);
  expect(bottom - top, 'the tooltip overlaps the "…" above').toBeGreaterThan(2);
  const target = { x: (left + right) / 2, y: (top + bottom) / 2 };

  // The pointer comes to rest there, so the row above shows its "…"; the
  // tooltip stays up with the focus.
  await page.mouse.move(target.x, target.y);
  await expect(
    page.locator(id(`automation-more-group-${ids[0]}`)),
    "the row above, not the tooltip, has the pointer"
  ).toHaveCSS("opacity", "1");
  await expect(tooltip).toBeVisible();

  // The hit test finds the button, not the tooltip or its wrapper.
  expect(await hits(above, target)).toBe(true);

  // And a click there opens the row above's menu.
  await page.mouse.click(target.x, target.y);
  await expect(page.locator("[role=menu]")).toBeVisible();
  await expect(above).toHaveAttribute("aria-expanded", "true");
});
