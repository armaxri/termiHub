/**
 * #6657: the permissions dialog's Octal field shows a whole four-digit mode.
 * Since special bits are kept (#6653) a mode like 6755 has four digits; the
 * field used to be about 3px too narrow, so the last digit was cut off in
 * every theme. Renders the real dialog (harness/permissions-octal.html) for
 * modes with and without special bits and checks the text fits its field.
 */

import { expect, test } from "@playwright/test";

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"] as const;

/** `ls`-style mode → the octal text the field must show whole. */
const MODES: Array<[string, string]> = [
  ["rwsr-sr-x", "6755"], // deploy-helper: setuid + setgid
  ["rwxrwxrwt", "1777"], // sticky
  ["rwsrwsrwt", "7777"], // every bit: the widest digits the field can hold
  ["rw-r--r--", "644"], // no special bits: three digits
];

test.use({ viewport: { width: 1000, height: 800 } });

for (const theme of THEMES) {
  test(`the octal field shows the whole mode in ${theme}`, async ({ page }) => {
    for (const [perm, octal] of MODES) {
      await page.goto(`/tests/visual/harness/permissions-octal.html?theme=${theme}&perm=${perm}`);
      const input = page.locator("[data-testid=permissions-octal]");
      await expect(input).toHaveValue(octal);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      // Focused, so the caret's room counts too.
      await input.focus();
      const fit = await input.evaluate((el: HTMLInputElement) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      expect(fit.scrollWidth, `${perm} (${octal}) is cut off in ${theme}`).toBeLessThanOrEqual(
        fit.clientWidth
      );
    }
  });
}
