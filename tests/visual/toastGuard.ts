/**
 * Checks that a capture carries no failure toast and no raw program error in
 * any toast (#10048, #10070). `visualTest.ts` runs them before every
 * screenshot; a spec may also call them itself. This module must not register
 * tests.
 */

import { expect, type Page } from "@playwright/test";

/**
 * Text of a JavaScript runtime error in V8 and JavaScriptCore wording
 * ("Cannot read properties of undefined", "x is not a function", …). The app
 * words such an error plainly (`failureReason`, #10070), so it showing in a
 * toast means a call site bypassed that path.
 */
export const RAW_ERROR_TEXT =
  /Cannot (?:read|set) propert|Cannot destructure property|is not an object \(evaluating|is not a function|is not a constructor|is not iterable|\b(?:Type|Reference|Range|Syntax|Eval)Error\b|Maximum call stack size exceeded|Unexpected end of JSON input|JSON Parse error/;

/**
 * Fail when a failure toast shows (#10048). A shot that is not about a failure
 * must not carry one: it is usually a gap in the harness mock, and it draws the
 * reviewer's eye away from the surface under review. The message names the toast.
 */
export async function expectNoFailureToast(page: Page): Promise<void> {
  const failures = page.locator('[data-sonner-toast][data-type="error"]');
  expect(
    await failures.allTextContents(),
    "failure toasts in the shot: fix the harness mock, or opt the spec out with " +
      "test.use({ failureToastInShots: true }) when the failure is what it shows"
  ).toEqual([]);
}

/**
 * Fail when any toast shows a raw JavaScript error as its text (#10070). The
 * text behind a toast's Details disclosure is where the raw error belongs, so
 * it is left out.
 */
export async function expectNoRawErrorToast(page: Page): Promise<void> {
  const shown = await page.locator("[data-sonner-toast]").evaluateAll((toasts) =>
    toasts.map((toast) => {
      const copy = toast.cloneNode(true) as Element;
      copy.querySelectorAll(".th-toast__details").forEach((details) => details.remove());
      return (copy.textContent ?? "").trim();
    })
  );
  expect(
    shown.filter((text) => RAW_ERROR_TEXT.test(text)),
    "toasts that show a raw program error"
  ).toEqual([]);
}
