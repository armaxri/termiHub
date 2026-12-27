/**
 * The automation editor (#5818, slice 7) in the rendered app, at the minimum
 * window and the usual one: the dialog fits, its collapsed steps are one line
 * each and above the footer, an opened Type keys step and the triggers
 * fit its width, and the Add step menu is laid out inside the dialog.
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIALOG = "[data-testid=automation-editor-dialog]";
const id = (testId: string) => `[data-testid="${testId}"]`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Open the app on the Automations sidebar with the seeded library. */
async function openAutomations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
      loadAutomations(): Promise<void>;
    };
    if (state.sidebarView !== "automations") state.setSidebarView("automations");
    return state.loadAutomations();
  });
}

/** Open the editor on a stored automation from its row. */
async function edit(page: Page, automationId: string): Promise<void> {
  // Double-click, as on a connection row (#8097).
  await page.locator(id(`automation-item-${automationId}`)).dblclick();
  await page.locator(DIALOG).waitFor();
}

/**
 * A footer status line has its own full-width row above the actions (#9665),
 * the connection editor's layout: beside three buttons it was squeezed into a
 * 180 px column and wrapped to four ragged lines.
 */
async function expectStatusRow(page: Page, dialog: string, status: string): Promise<void> {
  const foot = page.locator(`${dialog} .ui-modal__foot`);
  // The footer's item that holds the line: its row, whatever wraps the text.
  const line = await page.locator(status).evaluate((el) => {
    let item: Element = el;
    while (item.parentElement && !item.parentElement.classList.contains("ui-modal__foot")) {
      item = item.parentElement;
    }
    const { y, width, height } = item.getBoundingClientRect();
    return { y, width, height };
  });
  const room = await foot.evaluate((el) => {
    const style = getComputedStyle(el);
    return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  });
  const buttons = await foot.locator(":scope > button, :scope > * > button").all();
  const tops = await Promise.all(buttons.map(async (b) => (await b.boundingBox())!.y));
  expect(line.width, `${status} takes the footer's full width`).toBeGreaterThanOrEqual(room * 0.95);
  expect(line.y + line.height, `${status} sits above the actions`).toBeLessThanOrEqual(
    Math.min(...tops)
  );
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`automation editor at ${size}`, () => {
    test.use({ viewport });

    /** Audit the dialog, check that it fits the window, and screenshot it. */
    async function check(page: Page, name: string): Promise<void> {
      await settle(page);
      const issues = await page.evaluate(auditLayout, {
        root: DIALOG,
        styledClasses: STYLED_CLASSES,
      });
      const box = (await page.locator(DIALOG).boundingBox())!;
      const path = join(SCREENS, "automation-editor", `${name}-${size}.png`);
      await page.screenshot({ path });
      await test.info().attach(`${name} (${size})`, { path, contentType: "image/png" });
      expect.soft(issues, name).toEqual([]);
      expect.soft(box.y).toBeGreaterThanOrEqual(0);
      expect.soft(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      const body = await page
        .locator(`${DIALOG} .ui-modal__body`)
        .evaluate((el) => [el.scrollWidth, el.clientWidth]);
      expect.soft(body[0], `${name} is wider than the dialog`).toBeLessThanOrEqual(body[1]);
    }

    test("keeps the steps of a stored automation in view", async ({ page }) => {
      await openAutomations(page);
      await edit(page, "wf-4");
      const save = (await page.locator(id("automation-editor-save")).boundingBox())!;
      const rows = page.locator(".automation-steps__list > .automation-step");
      expect(await rows.count()).toBe(5);
      for (const row of await rows.all()) {
        const box = (await row.boundingBox())!;
        expect(box.height).toBeLessThanOrEqual(48);
        expect(box.y + box.height).toBeLessThanOrEqual(save.y);
      }
      // Why it cannot run (a local program, switched off) reads above the actions.
      await expectStatusRow(page, DIALOG, id("automation-editor-footer-note"));
      await check(page, "steps");
      await page.locator(id("automation-editor-add-step")).click();
      await page.locator(id("automation-editor-add-step-loop")).waitFor();
      await check(page, "add-step");
      await page.keyboard.press("Escape");
      await page.locator(id("automation-editor-steps-toggle-all")).click();
      await check(page, "expanded");
    });

    test("a recorded automation shows its keys and speed on request", async ({ page }) => {
      await openAutomations(page);
      await edit(page, "m-1");
      await check(page, "recorded");
      await page.locator(id("automation-editor-step-toggle-0")).click();
      await check(page, "keys");
      await page.locator(id("automation-editor-step-more-0")).click();
      await page.locator(id("automation-editor-step-delete-0")).waitFor();
      await check(page, "step-menu");
    });

    test("triggers show their settings under themselves", async ({ page }) => {
      await openAutomations(page);
      await edit(page, "wf-2");
      await page.locator(id("automation-editor-when-toggle")).click();
      await page.locator(id("automation-trigger-pattern-0")).scrollIntoViewIfNeeded();
      await expect(page.locator(id("automation-editor-footer-note"))).toBeVisible();
      await expectStatusRow(page, DIALOG, id("automation-editor-footer-note"));
      await check(page, "triggers");
    });

    test("a save attempt shows every reason", async ({ page }) => {
      await openAutomations(page);
      // New ▾ ▸ Automation…, then a Type keys step (#8297).
      await page.locator(id("automation-new-btn")).click();
      await page.locator(id("automation-new-automation")).click();
      await page.locator(DIALOG).waitFor();
      await page.locator(id("automation-editor-add-step")).click();
      await page.locator(id("automation-editor-add-step-type-keys")).click();
      await check(page, "new-keys");
      await expect(page.locator(id("automation-editor-still-needed"))).toContainText(
        "Still needed:"
      );
      await expectStatusRow(page, DIALOG, id("automation-editor-still-needed"));
      // The line has its own row above the actions; the actions stay one row (#8080).
      const line = (await page.locator(id("automation-editor-still-needed")).boundingBox())!;
      const tops = await Promise.all(
        ["automation-editor-cancel", "automation-editor-save-run", "automation-editor-save"].map(
          async (testId) => (await page.locator(id(testId)).boundingBox())!
        )
      );
      expect(new Set(tops.map((b) => Math.round(b.y))).size).toBe(1);
      expect(line.y + line.height).toBeLessThanOrEqual(tops[0].y);
      // Save is aria-disabled while the editor is incomplete, yet a click still
      // runs and lists every reason. Playwright reads aria-disabled as "not
      // enabled", so the click skips that actionability wait.
      await page.locator(id("automation-editor-save-run")).click({ force: true });
      await expect(page.locator(id("automation-editor-keys-error-0-0"))).toBeVisible();
      // The footer says the click was refused, as the connection editor's does (#8327).
      await expect(page.locator(id("automation-editor-still-needed"))).toHaveText(
        /^Not saved\. Still needed: a name, step 1/
      );
      await expect(page.locator(id("automation-editor-name"))).toBeFocused();
      // One ring at a time (#6732): the focused Name in error draws its ring in
      // the error colour, never the blue focus ring around a red border.
      const ring = await page.locator(id("automation-editor-name")).evaluate((el) => {
        const probe = document.createElement("div");
        probe.style.color = "var(--color-error)";
        document.body.appendChild(probe);
        const error = getComputedStyle(probe).color;
        probe.style.color = "var(--focus-border)";
        const focus = getComputedStyle(probe).color;
        probe.remove();
        const style = getComputedStyle(el);
        return { shadow: style.boxShadow, border: style.borderTopColor, error, focus };
      });
      expect(ring.border).toBe(ring.error);
      expect(ring.shadow).toContain(ring.error);
      expect(ring.shadow).not.toContain(ring.focus);
      await check(page, "new-keys-errors");
    });

    test("the schedule editor opens in its place, and Back or Escape returns to it", async ({
      page,
    }) => {
      await openAutomations(page);
      await edit(page, "wf-2");
      // An unsaved edit that must survive the round trip (#7044).
      const name = page.locator(id("automation-editor-name"));
      const edited = `${await name.inputValue()} v2`;
      await name.fill(edited);
      await page.locator(id("automation-editor-when-toggle")).click();
      await page.locator(id("automation-editor-add-trigger")).click();
      await page.locator(id("automation-editor-add-schedule")).click();
      const schedule = page.locator(id("schedule-editor-dialog"));
      await schedule.waitFor();
      // In place of the automation editor: one dialog at a time (#7044).
      await expect(page.locator(DIALOG)).toHaveCount(0);
      await expect(page.locator('[role="dialog"]')).toHaveCount(1);
      await expect(page.locator(id("schedule-editor-back"))).toHaveText(/Back to the automation/);
      // A new schedule's name is empty with a hint, and required fields are marked (#7042).
      await expect(page.locator(id("schedule-editor-name"))).toHaveValue("");
      await expect(page.locator(id("schedule-editor-name"))).toHaveAttribute(
        "placeholder",
        "e.g. Nightly health check"
      );
      await expect(schedule.locator(".ui-field__required")).toHaveCount(4);
      await settle(page);
      await expect(page.locator(id("schedule-editor-still-needed"))).toContainText("Still needed:");
      await expectStatusRow(page, id("schedule-editor-dialog"), id("schedule-editor-summary"));
      await page.screenshot({
        path: join(SCREENS, "automation-editor", `schedule-new-${size}.png`),
      });
      await page.locator(id("schedule-editor-name")).fill("Every morning");
      await settle(page);
      const path = join(SCREENS, "automation-editor", `schedule-${size}.png`);
      await page.screenshot({ path });
      await test.info().attach(`schedule (${size})`, { path, contentType: "image/png" });
      // Escape asks about the schedule's edits, then returns to the automation.
      await page.keyboard.press("Escape");
      await page.locator(id("unsaved-changes-just-close")).click();
      await expect(schedule).toBeHidden();
      await expect(page.locator(DIALOG)).toBeVisible();
      await expect(name).toHaveValue(edited);
      await expect(page.locator(id("automation-editor-add-trigger"))).toBeFocused();
      await check(page, "schedule-back");
      // Back does the same.
      await page.locator(id("automation-editor-add-trigger")).click();
      await page.locator(id("automation-editor-add-schedule")).click();
      await schedule.waitFor();
      await page.locator(id("schedule-editor-back")).click();
      await expect(schedule).toBeHidden();
      await expect(name).toHaveValue(edited);
      await expect(page.locator(id("automation-editor-add-trigger"))).toBeFocused();
    });

    test("steps are reordered, deleted and brought back by keyboard alone", async ({ page }) => {
      await openAutomations(page);
      await edit(page, "wf-4");
      const kinds = () =>
        page
          .locator(".automation-steps__list > .automation-step .automation-step__kind")
          .evaluateAll((els) => els.map((el) => el.getAttribute("data-kind")));
      await page.locator(id("automation-editor-step-grip-1")).focus();
      // The shared move chord of every list (#9306).
      await page.keyboard.press("ControlOrMeta+Shift+ArrowUp");
      await expect(page.locator(id("automation-editor-step-grip-0"))).toBeFocused();
      expect((await kinds()).slice(0, 2)).toEqual(["send-command", "type-keys"]);
      await page.locator(id("automation-editor-step-more-4")).focus();
      await page.keyboard.press("Enter");
      await page.locator(id("automation-editor-step-delete-4")).waitFor();
      await page.keyboard.press("End");
      await expect(page.locator(id("automation-editor-step-delete-4"))).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator(id("automation-editor-step-toggle-3"))).toBeFocused();
      expect(await kinds()).toHaveLength(4);
      await page.locator(id("automation-editor-step-undo")).focus();
      await page.keyboard.press("Enter");
      expect(await kinds()).toHaveLength(5);
      await page.locator(id("automation-editor-step-more-0")).focus();
      await page.keyboard.press("Enter");
      await page.locator(id("automation-editor-step-failure-menu-0")).waitFor();
      await page.keyboard.press("Enter");
      await expect(page.locator(id("automation-editor-step-on-failure-0"))).toBeFocused();
      // Escape in an open menu closes the menu, not the editor.
      await page.locator(id("automation-editor-add-step")).focus();
      await page.keyboard.press("Enter");
      await page.locator(id("automation-editor-add-step-wait")).waitFor();
      await page.keyboard.press("Escape");
      await expect(page.locator(DIALOG)).toBeVisible();
      await expect(page.locator(id("automation-editor-add-step"))).toBeFocused();
    });

    test("a failed run's Edit step N lands on that step, opened and focused (#8295)", async ({
      page,
    }) => {
      await openAutomations(page);
      // What the failure toast's "Edit step 3" asks for.
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent("termihub:edit-automation", {
            detail: { automationId: "wf-4", step: { path: "2", note: "It never appeared." } },
          })
        )
      );
      await page.locator(DIALOG).waitFor();
      const row = page.locator(id("automation-editor-step-2"));
      await expect(page.locator(id("automation-editor-step-body-2"))).toBeVisible();
      await expect(page.locator(id("automation-editor-step-body-0"))).toHaveCount(0);
      await expect(page.locator(id("automation-editor-step-failed-2"))).toContainText(
        "It never appeared."
      );
      expect(await row.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      // In view inside the dialog's scroll area.
      const body = (await page.locator(`${DIALOG} .ui-modal__body`).boundingBox())!;
      const box = (await row.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(body.y - 1);
      expect(box.y).toBeLessThan(body.y + body.height);
      await check(page, "failed-step");
    });

    test("Edit step N.M lands on the step inside a conditional (#8326)", async ({ page }) => {
      await openAutomations(page);
      // What "Edit step 4.1" asks for when the run failed in the Then branch.
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent("termihub:edit-automation", {
            detail: { automationId: "wf-4", step: { path: "3-then-0", note: "Waited too long." } },
          })
        )
      );
      await page.locator(DIALOG).waitFor();
      await expect(page.locator(id("automation-editor-step-body-3"))).toBeVisible();
      await expect(page.locator(id("automation-editor-step-body-3-then-0"))).toBeVisible();
      await expect(page.locator(id("automation-editor-step-body-2"))).toHaveCount(0);
      await expect(page.locator(id("automation-editor-step-failed-3"))).toHaveCount(0);
      await expect(page.locator(id("automation-editor-step-failed-3-then-0"))).toContainText(
        "Waited too long."
      );
      const row = page.locator(id("automation-editor-step-3-then-0"));
      expect(await row.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    });

    test("Add step below… opens at the gap, marked, clear of its row (#8299)", async ({ page }) => {
      await openAutomations(page);
      await edit(page, "wf-4");
      await page.locator(id("automation-editor-step-more-1")).click();
      await page.locator(id("automation-editor-step-add-below-1")).click();
      await page.locator(id("automation-editor-step-add-below-1-wait")).waitFor();
      const marker = page.locator(id("automation-editor-insert-marker-2"));
      await expect(marker).toBeVisible();
      const menu = (await page.locator("[role=menu]").last().boundingBox())!;
      const overlaps = (b: { x: number; y: number; width: number; height: number }) =>
        b.x < menu.x + menu.width &&
        menu.x < b.x + b.width &&
        b.y < menu.y + menu.height &&
        menu.y < b.y + b.height;
      const asking = (await page.locator(id("automation-editor-step-1")).boundingBox())!;
      expect(overlaps(asking), "the kinds cover the row they add below").toBe(false);
      expect(overlaps((await marker.boundingBox())!), "the kinds cover the marker").toBe(false);
      expect(menu.y + menu.height).toBeLessThanOrEqual(viewport.height);
      await check(page, "add-below");
      await page.keyboard.press("Escape");
      await expect(marker).toHaveCount(0);
      await expect(page.locator(id("automation-editor-step-more-1"))).toBeFocused();
    });

    test("a step is dragged by its handle", async ({ page }) => {
      await openAutomations(page);
      await edit(page, "wf-4");
      const from = (await page.locator(id("automation-editor-step-grip-0")).boundingBox())!;
      const to = (await page.locator(id("automation-editor-step-2")).boundingBox())!;
      await page.mouse.move(from.x + 5, from.y + 5);
      await page.mouse.down();
      await page.mouse.move(from.x + 5, from.y + 30, { steps: 4 });
      await page.mouse.move(from.x + 5, to.y + to.height / 2, { steps: 8 });
      await page.mouse.up();
      await expect(page.locator(id("automation-editor-step-kind-2"))).toHaveAttribute(
        "data-kind",
        "type-keys"
      );
    });

    test("a step is dragged into a condition's branch (#9306)", async ({ page }) => {
      await openAutomations(page);
      await edit(page, "wf-4");
      await page.locator(id("automation-editor-step-toggle-3")).click();
      // The step below the condition goes into its Then, both in view at every size.
      await page.locator(id("automation-editor-step-4")).scrollIntoViewIfNeeded();
      const from = (await page.locator(id("automation-editor-step-grip-4")).boundingBox())!;
      const to = (await page.locator(id("automation-editor-step-3-then-0")).boundingBox())!;
      await page.mouse.move(from.x + 5, from.y + 5);
      await page.mouse.down();
      await page.mouse.move(from.x + 5, from.y - 30, { steps: 4 });
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
      await page.mouse.up();
      await expect(page.locator(id("automation-editor-step-kind-3-then-0"))).toHaveAttribute(
        "data-kind",
        "run-local-process"
      );
      await expect(page.locator(id("automation-editor-step-kind-3-then-1"))).toHaveAttribute(
        "data-kind",
        "wait"
      );
      await expect(page.locator(id("automation-editor-step-4"))).toHaveCount(0);
    });

    test("a step is moved into a loop from its menu (#9306)", async ({ page }) => {
      await openAutomations(page);
      await edit(page, "wf-4");
      await page.locator(id("automation-editor-add-step")).click();
      await page.locator(id("automation-editor-add-step-loop")).click();
      await page.locator(id("automation-editor-step-more-0")).click();
      await page.locator(id("automation-editor-step-move-to-0")).click();
      const submenu = page.locator(id("automation-editor-step-move-to-0-submenu"));
      await submenu.getByText("Loop 6 › Do").click();
      await expect(page.locator(id("automation-editor-step-kind-4-body-0"))).toHaveAttribute(
        "data-kind",
        "type-keys"
      );
      await expect(page.locator(id("automation-editor-step-grip-4-body-0"))).toBeFocused();
      await check(page, "step-in-loop");
    });
  });
}
