/**
 * #7822: the "more entries" footer of a session folder larger than one
 * listing (#7747), rendered by the real `FileBrowserMoreEntries` in a gallery
 * (harness/file-browser-more.html) at the default sidebar width. The normal
 * state says what was loaded and that sort and filter cover only that; with
 * hidden files hidden it names them; with a filter it counts the matches; a
 * failed page is an error alert (icon, error tone) that keeps Retry. Checks
 * the text, the roles and that nothing overflows the sidebar, then
 * screenshots each state in Dark and Light to `screens/file-browser-more/`.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { SCREENS } from "./surfaces";

const PARTIAL = "Sort and filter cover only the loaded entries.";

const STATES = [
  {
    state: "partial",
    text: `Loaded the first 50,000 entries. More are available. ${PARTIAL}`,
    role: "status",
    button: "Load more",
  },
  {
    state: "hidden",
    text: `Loaded the first 50,000 entries (1,300 hidden). More are available. ${PARTIAL}`,
    role: "status",
    button: "Load more",
  },
  {
    state: "filter",
    text: `12 matches in the first 50,000 entries. More are available. ${PARTIAL}`,
    role: "status",
    button: "Load more",
  },
  {
    state: "error",
    text: "Couldn't list the rest of this folder: the connection closed.",
    role: "alert",
    button: "Retry",
  },
] as const;

test.use({ viewport: { width: 600, height: 300 }, locale: "en-US" });

for (const theme of ["dark", "light"] as const) {
  test(`the paged-folder footer is honest about a partial listing (${theme})`, async ({
    page,
  }, testInfo) => {
    for (const s of STATES) {
      await page.goto(
        `/tests/visual/harness/file-browser-more.html?theme=${theme}&state=${s.state}`
      );
      const footer = page.locator("[data-testid=file-browser-more]");
      const text = page.locator("[data-testid=file-browser-more-text]");
      await expect(text).toHaveText(s.text);
      await expect(text).toHaveAttribute("role", s.role);
      await expect(page.locator("[data-testid=file-browser-load-more]")).toHaveText(s.button);
      if (s.state === "error") {
        await expect(text).toHaveAttribute("data-kind", "error");
        await expect(text.locator("svg")).toBeVisible();
        // Retry draws the app's retry glyph, not "Load more"'s (#8319).
        await expect(
          page.locator("[data-testid=file-browser-load-more] .lucide-refresh-cw")
        ).toHaveCount(1);
      } else {
        await expect(
          page.locator("[data-testid=file-browser-load-more] .lucide-list-plus")
        ).toHaveCount(1);
      }

      // Nothing spills out of the 300px sidebar.
      const overflow = await footer.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return Array.from(el.querySelectorAll("*")).some(
          (child) => child.getBoundingClientRect().right > box.right + 0.5
        );
      });
      expect.soft(overflow, `${theme}/${s.state}: content overflows the sidebar`).toBe(false);

      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const file = join(SCREENS, "file-browser-more", `${s.state}-${theme}.png`);
      await page.locator("[data-testid=file-browser-more-slot]").screenshot({ path: file });
      await testInfo.attach(`paged-folder footer ${s.state} (${theme})`, {
        path: file,
        contentType: "image/png",
      });
    }
  });
}
