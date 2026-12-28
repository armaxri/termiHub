/**
 * Failure octagons outside banners are red (#8242, #8243): the file browser's
 * full-pane connect error (an `EmptyState`), the "Import from ~/.ssh/config"
 * dialog whose read failed, and the remote-desktop "Upload to folder" dialog
 * whose listing failed, from the real components in
 * harness/failure-tones.html, in Dark and Light. The octagon computes to
 * `--color-error`; the text around it keeps its own colour.
 */
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { meaningTone } from "./meaningTone";
import { SCREENS } from "./surfaces";

const DIR = join(SCREENS, "failure-tones");
const THEMES = ["dark", "light"] as const;
const id = (testId: string) => `[data-testid="${testId}"]`;

const SURFACES = [
  {
    surface: "empty",
    shows: id("failure-tones-empty"),
    glyph: `${id("failure-tones-empty")} .ui-empty__icon svg`,
    text: `${id("failure-tones-empty")} .ui-empty__title`,
    textToken: "--text-secondary",
  },
  {
    surface: "ssh-config",
    shows: id("ssh-config-import-error"),
    glyph: `${id("ssh-config-import-error")} .ui-empty__icon svg`,
    text: `${id("ssh-config-import-error")} .ui-empty__title`,
    textToken: "--text-secondary",
  },
  {
    surface: "rdp-folder",
    // The file browser's failure callout with Retry (#8479, #9718).
    shows: ".rd-folder-picker .file-browser__error",
    glyph: ".rd-folder-picker .file-browser__error .ui-callout__icon svg",
    text: ".rd-folder-picker .file-browser__error-message",
    textToken: "--text-primary",
  },
] as const;

for (const theme of THEMES) {
  for (const { surface, shows, glyph, text, textToken } of SURFACES) {
    test(`${surface} failure octagon is red in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: 800, height: 600 });
      await page.goto(`/tests/visual/harness/failure-tones.html?theme=${theme}&surface=${surface}`);
      await expect(page.locator(shows)).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const tone = await page.evaluate(meaningTone, { selector: glyph, textOf: text });
      expect(tone.color).toBe(tone.error);
      // The text keeps its own colour: the empty state's --text-secondary, the
      // listing error's --text-primary (#5740).
      const expected = await page.evaluate(
        ({ selector, token }) => {
          const probe = document.createElement("span");
          probe.style.color = `var(${token})`;
          document.querySelector(selector)!.appendChild(probe);
          const value = getComputedStyle(probe).color;
          probe.remove();
          return value;
        },
        { selector: shows, token: textToken }
      );
      expect(tone.text).toBe(expected);
      expect(tone.text).not.toBe(tone.error);

      await page.screenshot({ path: join(DIR, `${surface}--${theme}.png`) });
    });
  }
}
