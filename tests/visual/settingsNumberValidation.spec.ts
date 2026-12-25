/**
 * Settings number fields validate before they apply (#7136), checked in the
 * rendered app:
 *
 * - an out-of-range font size shows a plain inline error and is not applied;
 * - that error sits directly under the input, before the hint and notes (#8453);
 * - leaving the field puts the last valid value back;
 * - the line height hint and minimum match what xterm accepts (1.0–2.0);
 * - an out-of-range interface size shows the error instead of being ignored;
 * - the line height value and its hint use the same decimal separator, in a
 *   comma locale too, and typing either "1,2" or "1.2" is accepted (#8408).
 *
 * Screenshots land in the usual screens/ folder for human review.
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

const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";
const ERROR = '[data-testid="settings-field-error"]';

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function openSettings(page: Page, category: string): Promise<void> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((cat) => {
    void window.__visual.store.getState().openSettingsTab({ category: cat });
  }, category);
  await page.locator(SETTINGS_PANEL).waitFor();
  await expect(page.locator(".settings-panel__lazy-fallback")).toHaveCount(0);
  await settle(page);
}

/** Whether the field still shows its "Default" tag, i.e. nothing was saved. */
async function atDefault(page: Page, testId: string): Promise<void> {
  await expect(page.locator(`[data-testid=${testId}-default]`)).toBeVisible();
}

test("an out-of-range font size shows an inline error and is not applied (#7136)", async ({
  page,
}) => {
  await openSettings(page, "appearance");
  const input = page.locator("[data-testid=settings-font-size-input]");
  await input.fill("200");
  await input.press("Enter");
  const field = input.locator("xpath=ancestor::*[contains(@class,'settings-form__field')][1]");
  await expect(field.locator(ERROR)).toHaveText("Enter a whole number from 8 to 32");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await atDefault(page, "settings-font-size");
  await settle(page);
  await page.screenshot({ path: join(SCREENS, "settings-number", "font-size-error.png") });

  await input.blur();
  await expect(input).toHaveValue("14");
  await atDefault(page, "settings-font-size");

  await expect(page.locator("[data-testid=settings-line-height-hint]")).toHaveText(
    "Terminal and editor line height (1.0–2.0)."
  );
  await expect(page.locator("[data-testid=settings-line-height-input]")).toHaveAttribute(
    "aria-valuemin",
    "1"
  );
});

test("the font size error sits directly under its input (#8453)", async ({ page }) => {
  await openSettings(page, "appearance");
  const input = page.locator("[data-testid=settings-font-size-input]");
  await input.fill("200");
  await input.press("Enter");
  const field = input.locator("xpath=ancestor::*[contains(@class,'settings-form__field')][1]");
  const error = field.locator(ERROR);
  await expect(error).toBeVisible();
  // The error is the field's next row after the input: no hint or note between.
  const order = await field.evaluate((el) =>
    Array.from(el.children).map((child) =>
      child.matches('[data-testid="settings-field-error"]')
        ? "error"
        : child.querySelector("[data-testid=settings-font-size-input]")
          ? "input"
          : "other"
    )
  );
  expect(order.indexOf("error")).toBe(order.indexOf("input") + 1);
  const inputBox = await input.boundingBox();
  const errorBox = await error.boundingBox();
  expect(inputBox).not.toBeNull();
  expect(errorBox).not.toBeNull();
  const gap = errorBox!.y - (inputBox!.y + inputBox!.height);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(16);
});

test("a valid font size shows no error (#7136)", async ({ page }) => {
  await openSettings(page, "appearance");
  const input = page.locator("[data-testid=settings-font-size-input]");
  await input.fill("16");
  await input.press("Enter");
  await expect(page.locator(`${SETTINGS_PANEL} ${ERROR}`)).toHaveCount(0);
  await expect(input).not.toHaveAttribute("aria-invalid", "true");
});

test("an out-of-range interface size shows the error (#7136)", async ({ page }) => {
  await openSettings(page, "accessibility");
  const input = page.locator("[data-testid=settings-interface-zoom-input]");
  await input.fill("500");
  await input.press("Enter");
  const field = input.locator("xpath=ancestor::*[contains(@class,'settings-form__field')][1]");
  await expect(field.locator(ERROR)).toHaveText("Enter a whole number from 50 to 300");
  await atDefault(page, "settings-interface-zoom");
  await settle(page);
  await page.screenshot({ path: join(SCREENS, "settings-number", "interface-size-error.png") });
});

test.describe("in a comma locale (#8408)", () => {
  test.use({ locale: "de-DE" });

  test("line height value, hint and typing agree on the decimal comma", async ({ page }) => {
    await openSettings(page, "appearance");
    const input = page.locator("[data-testid=settings-line-height-input]");
    await expect(input).toHaveValue("1,0");
    await expect(page.locator("[data-testid=settings-line-height-hint]")).toHaveText(
      "Terminal and editor line height (1,0–2,0)."
    );
    // The visual harness does not persist settings, so applying is covered by
    // DefaultNumberInput.test.tsx; here both spellings must pass validation.
    for (const typed of ["1,2", "1.2"]) {
      await input.fill(typed);
      await input.press("Enter");
      await expect(page.locator(`${SETTINGS_PANEL} ${ERROR}`)).toHaveCount(0);
      await expect(input).not.toHaveAttribute("aria-invalid", "true");
    }
    await input.fill("1,25");
    await input.press("Enter");
    await expect(page.locator(`${SETTINGS_PANEL} ${ERROR}`)).toHaveText(
      "Enter a number from 1,0 to 2,0 in steps of 0,1"
    );
    await settle(page);
    await page.screenshot({ path: join(SCREENS, "settings-number", "line-height-de.png") });
  });
});
