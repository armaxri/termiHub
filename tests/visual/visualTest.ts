/**
 * The `test` every visual spec imports (#10070). It is Playwright's `test`
 * with one addition: before each screenshot of the page or of a locator, it
 * checks that no failure toast shows and that no toast shows a raw program
 * error ("Cannot read properties of undefined"). A failure toast in a shot is
 * almost always a gap in the harness mock, and it used to land in the review
 * screenshots unnoticed (#8452, #9986, #10048).
 *
 * A spec whose shots show a failure toast on purpose opts out of the first
 * check with `test.use({ failureToastInShots: true })` and a comment saying
 * why. The raw-error check still applies to it.
 *
 * Everything else is re-exported from `@playwright/test`.
 */

import { test as base, type Locator, type Page } from "@playwright/test";

import { expectNoFailureToast, expectNoRawErrorToast } from "./toastGuard";

export * from "@playwright/test";

/** Whether the running test's shots may show a failure toast. */
let failureToastAllowed = false;

/** Run the toast checks for a shot of `page`. */
async function guardShot(page: Page): Promise<void> {
  if (!failureToastAllowed) await expectNoFailureToast(page);
  await expectNoRawErrorToast(page);
}

/** Locator screenshots are checked through the prototype, once per worker. */
const guardedLocators = new WeakSet<object>();

function guardLocatorScreenshots(page: Page): void {
  const proto = Object.getPrototypeOf(page.locator("body")) as Locator;
  if (guardedLocators.has(proto)) return;
  guardedLocators.add(proto);
  const screenshot = proto.screenshot;
  proto.screenshot = async function (this: Locator, options) {
    await guardShot(this.page());
    return screenshot.call(this, options);
  };
}

export const test = base.extend<{ failureToastInShots: boolean }>({
  failureToastInShots: [false, { option: true }],
  page: async ({ page, failureToastInShots }, provide) => {
    failureToastAllowed = failureToastInShots;
    guardLocatorScreenshots(page);
    const screenshot = page.screenshot.bind(page);
    page.screenshot = async (options) => {
      await guardShot(page);
      return screenshot(options);
    };
    await provide(page);
  },
});
