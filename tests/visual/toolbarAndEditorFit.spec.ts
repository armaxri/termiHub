/**
 * Toolbar and connection-editor fit (#6702), checked in the rendered app:
 *
 * - the toolbar's "New tab group" control reads as a button (it has a
 *   border), and its keyboard focus ring is drawn whole, not clipped by the
 *   scrolling chip strip to a stray ")" arc;
 * - at 800x600 the new-connection editor's "Still needed: …" line, the reason
 *   Save is off, reads in full instead of being cut with an ellipsis.
 *
 * Screenshots land in the usual screens/ folder for human review.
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

const EDITOR = '.connection-editor:not([style*="display: none"])';

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, scenario?: VisualScenario): Promise<void> {
  if (scenario) {
    await page.addInitScript((sc) => {
      window.__VISUAL_SCENARIO__ = sc;
    }, scenario);
  }
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await settle(page);
}

/**
 * A new SSH connection (the sshType scenario offers the SSH type): its host is
 * still empty, so the footer says "Still needed: host". The name is derived
 * from the target since #6646, so a new local shell needs nothing and shows no
 * reason at all.
 */
async function openNewSshEditor(page: Page): Promise<Locator> {
  await boot(page, { sshType: true });
  await page.evaluate(() => {
    void window.__visual.store.getState().openConnectionEditorTab("new");
  });
  const editor = page.locator(EDITOR);
  await editor.waitFor();
  // A new connection starts as a local shell; pick SSH.
  await editor.locator("[data-testid=connection-editor-type-select]").click();
  await page.getByRole("option", { name: /^SSH/ }).click();
  await editor.locator("[data-testid=field-host]").waitFor({ timeout: 10_000 });
  return editor;
}

test.describe("toolbar New tab group control (#6702)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("reads as a button and shows its whole focus ring", async ({ page }) => {
    await boot(page);
    const add = page.locator("[data-testid=tab-group-add]");
    await expect(add).toHaveClass(/tab-group-chips__add--labelled/);
    await expect(add).toContainText("New tab group");

    const border = await add.evaluate((el) => {
      const s = getComputedStyle(el);
      return { style: s.borderTopStyle, width: parseFloat(s.borderTopWidth) };
    });
    expect(border.style, "the labelled control draws a border").toBe("solid");
    expect(border.width).toBeGreaterThan(0);

    await add.focus();
    // A keyboard focus, so :focus-visible draws the ring.
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(add).toBeFocused();
    const fit = await add.evaluate((el) => {
      const s = getComputedStyle(el);
      const ring = parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset);
      const box = el.getBoundingClientRect();
      const strip = el.closest(".tab-group-chips")!.getBoundingClientRect();
      return {
        outline: s.outlineStyle,
        ring,
        top: box.top - ring - strip.top,
        bottom: strip.bottom - (box.bottom + ring),
        left: box.left - ring - strip.left,
      };
    });
    expect(fit.outline, "the control shows a focus ring").not.toBe("none");
    expect(fit.ring).toBeGreaterThan(0);
    // The strip scrolls and so clips: the ring must lie inside it on every side.
    expect(fit.top, "ring room above").toBeGreaterThanOrEqual(0);
    expect(fit.bottom, "ring room below").toBeGreaterThanOrEqual(0);
    expect(fit.left, "ring room at the start").toBeGreaterThanOrEqual(0);
    await page.screenshot({
      path: join(SCREENS, "toolbar-and-editor-fit", "tab-group-add-focus.png"),
      clip: { x: 0, y: 0, width: 1280, height: 120 },
    });
  });
});

test.describe("connection editor footer reason at 800x600 (#6702)", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("the Still needed line reads in full above the buttons", async ({ page }) => {
    const editor = await openNewSshEditor(page);
    const reason = editor.locator("[data-testid=connection-editor-still-needed]");
    await expect(reason).toContainText("Still needed");
    const text = reason.locator(".ui-inline-status__text");
    const cut = await text.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      overflow: getComputedStyle(el).textOverflow,
      white: getComputedStyle(el).whiteSpace,
    }));
    expect(cut.scrollWidth, `the reason is not cut (${JSON.stringify(cut)})`).toBeLessThanOrEqual(
      cut.clientWidth
    );

    // Its own row above the buttons, every button still inside the footer.
    const footer = editor.locator("[data-testid=connection-editor-actions]");
    const footerBox = (await footer.boundingBox())!;
    const reasonBox = (await reason.boundingBox())!;
    for (const testId of ["connection-editor-cancel", "connection-editor-save"]) {
      const box = (await editor.locator(`[data-testid=${testId}]`).boundingBox())!;
      expect(box.y, `${testId} sits below the reason`).toBeGreaterThanOrEqual(
        reasonBox.y + reasonBox.height
      );
      expect(box.x + box.width, `${testId} inside the footer`).toBeLessThanOrEqual(
        footerBox.x + footerBox.width
      );
    }
    await footer.screenshot({
      path: join(SCREENS, "toolbar-and-editor-fit", "editor-footer-800.png"),
    });

    // Once nothing is missing the row goes, and the footer is one line again.
    await editor.locator("[data-testid=field-host]").fill("build.example.com");
    // The real SSH schema requires a username too (#10057).
    await editor.locator("[data-testid=field-username]").fill("builder");
    await expect(reason).toBeEmpty();
    const save = (await editor.locator("[data-testid=connection-editor-save]").boundingBox())!;
    const cancel = (await editor.locator("[data-testid=connection-editor-cancel]").boundingBox())!;
    expect(Math.abs(save.y - cancel.y)).toBeLessThan(1);
  });
});

test.describe("connection editor footer at 1280x800 (#6702)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("keeps the reason beside the buttons on one row", async ({ page }) => {
    const editor = await openNewSshEditor(page);
    const reason = editor.locator("[data-testid=connection-editor-still-needed]");
    await expect(reason).toContainText("Still needed");
    const reasonBox = (await reason.boundingBox())!;
    const cancel = (await editor.locator("[data-testid=connection-editor-cancel]").boundingBox())!;
    // Same row: the reason's vertical middle lies within the Cancel button.
    const middle = reasonBox.y + reasonBox.height / 2;
    expect(middle).toBeGreaterThan(cancel.y);
    expect(middle).toBeLessThan(cancel.y + cancel.height);
  });
});
