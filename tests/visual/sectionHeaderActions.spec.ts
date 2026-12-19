/**
 * #8180: section-header actions follow the toolbar rules (docs/design-system.md,
 * "Header order"). No section header shows a destructive action inline, and
 * none shows an icon-only action other than its section's "New <thing>" plus:
 * the rest are labelled, and a destructive one lives in the header's one "…"
 * (`menuEntries`), as Recent's Clear history… does in its toolbar (#8160).
 * Automations ▸ History's "…" ends with "Clear history…"; Network tools ▸
 * Monitors has no Refresh (the list is live). Checked at 800x600 with the
 * sidebar at its minimum width and at 1280x800, dark and light.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts
 * sectionHeaderActions --workers=1`. The shots land in
 * `test-results/screens/section-header-actions/`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { sizeSidebarToMin } from "./sidebarSize";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "section-header-actions");

/**
 * Inline controls allowed to be icon-only though they are not a New plus, each
 * with the issue that removes it: Schedules' Pause all folds to its icon at a
 * narrow width (#8192 moves it into the header's "…").
 */
const ICON_ONLY_ALLOWED = new Set(["schedules-pause-toggle"]);

/** Every view whose list has section headers in the harness. */
const VIEWS = ["connections", "automations", "services", "network-tools"];

/** Two frames and a short pause: ResizeObservers have run. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await page.waitForTimeout(200);
}

async function showView(page: Page, view: string): Promise<void> {
  await page.evaluate((v) => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== v || state.sidebarCollapsed) state.setSidebarView(v);
  }, view);
  await page.locator("[data-testid=sidebar] .sidebar-toolbar").first().waitFor();
  await settle(page);
}

/** One inline control of a section header, as the guard reads it. */
interface HeaderControl {
  header: string;
  testId: string | null;
  text: string;
  name: string;
  destructive: boolean;
}

/**
 * The inline controls of every visible section header: everything but the
 * disclosure (the title) and the header's one "…".
 */
async function readHeaderControls(page: Page): Promise<HeaderControl[]> {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-testid=sidebar] .sidebar-section-header")
    )
      .filter((h) => h.getBoundingClientRect().height > 0)
      .flatMap((h) => {
        const header = (
          h.querySelector(".sidebar-section-header__text")?.textContent ?? "?"
        ).trim();
        return Array.from(h.querySelectorAll<HTMLButtonElement>("button"))
          .filter((b) => !b.closest(".ui-toolbar__measure"))
          .filter((b) => b.getBoundingClientRect().width > 0)
          .filter((b) => !b.classList.contains("sidebar-section-header__toggle"))
          .filter((b) => !b.classList.contains("ui-toolbar__overflow"))
          .map((b) => {
            const svg = b.querySelector("svg")?.getAttribute("class") ?? "";
            return {
              header,
              testId: b.getAttribute("data-testid"),
              text: (b.textContent ?? "").trim(),
              name: b.getAttribute("aria-label") ?? (b.textContent ?? "").trim(),
              destructive: /\blucide-trash/.test(svg) || /danger/.test(b.className),
            };
          });
      })
  );
}

for (const [width, height] of [
  [800, 600],
  [1280, 800],
] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`section headers follow the toolbar rules (${width}x${height}, ${theme})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.goto("/tests/visual/harness/index.html");
      await page.waitForFunction(() => window.__visual !== undefined);
      await page.locator("[data-testid=sidebar]").waitFor();
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      if (width === 800) await sizeSidebarToMin(page);

      const problems: string[] = [];
      for (const view of VIEWS) {
        await showView(page, view);
        if (view === "automations") {
          // History open, so its clear is live.
          const toggle = page.locator("[data-testid=automation-history-toggle]");
          if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
          await page.locator("[data-testid=automation-history-list]").waitFor();
          await settle(page);
        }
        await page
          .locator("[data-testid=sidebar]")
          .screenshot({ path: join(DIR, `${view}-${width}-${theme}.png`) });

        for (const c of await readHeaderControls(page)) {
          const who = `${view}/${c.header}: ${c.testId ?? c.name}`;
          if (c.destructive) problems.push(`${who} is a destructive inline action`);
          // The section's own "New <thing>" plus is the one icon-only control.
          if (c.text === "" && !/^New \S/.test(c.name) && !ICON_ONLY_ALLOWED.has(c.testId ?? ""))
            problems.push(`${who} is an icon-only inline action`);
        }

        if (view === "network-tools") {
          if ((await page.locator("[data-testid=network-refresh-monitors]").count()) > 0)
            problems.push("network-tools: Monitors still has a Refresh");
        }

        if (view === "automations") {
          // History's clear is in its header's "…", last, in Recent's words.
          await page.locator("[data-testid=automation-history-header-overflow]").click();
          const items = page.locator('[role="menu"] [role="menuitem"]');
          await items.first().waitFor();
          const last = items.last();
          if ((await last.getAttribute("data-testid")) !== "automation-history-clear")
            problems.push(`automations: History's "…" does not end with its clear`);
          else {
            if (((await last.textContent()) ?? "").trim() !== "Clear history…")
              problems.push(`automations: History's clear reads "${await last.textContent()}"`);
            if (!/danger/.test((await last.getAttribute("class")) ?? ""))
              problems.push("automations: History's clear is not drawn as destructive");
          }
          await page.screenshot({ path: join(DIR, `automations-${width}-${theme}-menu-open.png`) });
          await page.keyboard.press("Escape");
          await expect(page.locator('[role="menu"]')).toHaveCount(0);
        }
      }
      expect(problems).toEqual([]);
    });
  }
}
