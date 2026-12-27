/**
 * The shared label / value fact list in two security confirmations (#9678):
 * "Save with sudo" shows the whole remote path the user approves and "Open
 * link?" the whole URL, from the real components in harness/fact-lists.html.
 * At 800x600 and 1280x800, in Dark and Light:
 *
 * - the facts are the shared `DetailsList` (`dl.ui-details`);
 * - the value is the full text, never ellipsized, and it wraps rather than
 *   being clipped: the cell does not scroll and lies inside the dialog;
 * - the labels share one column, so every value starts at the same x.
 */
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { SCREENS } from "./surfaces";

const DIR = join(SCREENS, "fact-lists");
const THEMES = ["dark", "light"] as const;
const VIEWPORTS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
] as const;
const id = (testId: string) => `[data-testid="${testId}"]`;

const SURFACES = [
  {
    surface: "sudo",
    value: id("sudo-prompt-target"),
    full: "/etc/systemd/system/multi-user.target.wants/termihub-visual-check-very-long-unit-name.service",
  },
  {
    surface: "link",
    value: id("terminal-link-confirm-target"),
    full: "https://downloads.example.com/releases/termihub/nightly/2026-12-27/termihub-universal-darwin.dmg?token=abcdef0123456789",
  },
] as const;

for (const theme of THEMES) {
  for (const viewport of VIEWPORTS) {
    for (const { surface, value, full } of SURFACES) {
      const size = `${viewport.width}x${viewport.height}`;
      test(`${surface} shows its whole value at ${size} in ${theme}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.goto(`/tests/visual/harness/fact-lists.html?theme=${theme}&surface=${surface}`);
        await expect(page.locator(value)).toBeVisible();
        await page.evaluate(() => document.fonts.ready.then(() => undefined));

        await expect(page.locator(value)).toHaveText(full);
        const facts = await page.evaluate((valueSel) => {
          const cell = document.querySelector<HTMLElement>(valueSel)!;
          const dl = cell.closest("dl")!;
          const box = cell.closest<HTMLElement>("[role=dialog]")!.getBoundingClientRect();
          const rect = cell.getBoundingClientRect();
          const style = getComputedStyle(cell);
          const valueLefts = Array.from(dl.querySelectorAll("dd"), (dd) =>
            Math.round(dd.getBoundingClientRect().left)
          );
          const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
          return {
            shared: dl.classList.contains("ui-details"),
            ellipsis: style.textOverflow === "ellipsis",
            scrolls: cell.scrollWidth > cell.clientWidth + 1,
            inside: rect.left >= box.left - 1 && rect.right <= box.right + 1,
            lines: Math.round(rect.height / lineHeight),
            lefts: [...new Set(valueLefts)],
          };
        }, value);
        expect(facts.shared).toBe(true);
        expect(facts.ellipsis).toBe(false);
        expect(facts.scrolls).toBe(false);
        expect(facts.inside).toBe(true);
        // Too long for one line, it wraps instead of being cut.
        expect(facts.lines).toBeGreaterThan(1);
        expect(facts.lefts).toHaveLength(1);

        await page.screenshot({ path: join(DIR, `${surface}--${size}--${theme}.png`) });
      });
    }
  }
}
