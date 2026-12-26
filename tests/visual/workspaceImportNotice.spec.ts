/**
 * The workspace import notice (#8545, #8954), in the rendered app at 800x600:
 * the file is previewed first, and Import ends in one summary, "Imported 1
 * workspace", whose second line says the connection that is not here and
 * that 2 tabs wait for your confirmation, with Review… and Undo. A tab that
 * points at a missing connection is said in plain words behind the summary's
 * Details. Review opens the workspace editor at "Imported commands and
 * connections", and the imported workspace's row carries the shared Blocked
 * mark. Screenshotted in dark and light for human review.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts workspaceImportNotice --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const id = (testId: string) => `[data-testid="${testId}"]`;

const THEMES = ["dark", "light"] as const;

const SCENARIO: VisualScenario = {
  importHeld: true,
  openFile: { path: "/home/me/workspaces.json", text: "{}" },
  answers: {
    import_workspaces: {
      importedCount: 1,
      warnings: [
        "Workspace “test” references connection “old db”, which no longer exists. " +
          "The tab was kept but will not connect until the connection is restored.",
      ],
      untrustedTabs: [
        { workspaceName: "test", tabTitle: "Build", command: "make deploy" },
        {
          workspaceName: "test",
          tabTitle: "Release",
          command: "ssh deploy@build-server.example.com ./release.sh",
        },
      ].map((tab) => ({ ...tab, workspaceId: "ws-1", spawnsLocalProcess: false })),
      entries: [
        {
          name: "test",
          importedName: "test",
          outcome: "imported",
          clash: false,
          tabCount: 3,
          unlinkedConnections: 1,
          heldTabs: 2,
        },
      ],
    },
  },
};

test.use({ viewport: { width: 800, height: 600 }, timezoneId: "UTC", locale: "en-US" });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Screenshot the page in each theme under `workspace-import/<name>-<theme>.png`. */
async function captureThemes(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "workspace-import", `${name}-800x600-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
  }
}

test("an import with held tabs is one short warning with Review", async ({ page }, testInfo) => {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(() => {
    void (
      window.__visual.store.getState() as unknown as {
        openSettingsTab: (o: { category: string }) => void;
      }
    ).openSettingsTab({ category: "import" });
  });
  await page.locator(id("import-migration-workspaces-import-btn")).click();

  // The file is previewed first (#8954); only Import changes anything.
  const preview = page.locator(id("confirm-workspace-import-dialog"));
  await expect(preview).toBeVisible();
  await expect(page.locator(id("workspace-import-row-0"))).toContainText("2 tabs to confirm");
  await captureThemes(page, testInfo, "preview");
  await page.locator(id("confirm-workspace-import-confirm")).click();
  await expect(preview).toHaveCount(0);

  // One summary: what came in and what it still needs, with Review and Undo.
  const review = page.locator(id("workspace-import-review"));
  await expect(review).toHaveText("Review…");
  // Review is the link, so Undo keeps its one look (#9110).
  await expect(review).toHaveClass(/th-toast__link/);
  const notice = page.locator("[data-sonner-toast]", { has: review });
  await expect(notice).toContainText("Imported 1 workspace");
  await expect(notice).toContainText("1 connection the tabs open is not on this machine.");
  await expect(notice).toContainText(
    "2 tabs wait for your confirmation before they run or connect."
  );
  // The tabs are listed where they are confirmed, not in the toast.
  await expect(notice).not.toContainText("make deploy");
  // The warning about the missing connection waits behind Details.
  const warning = notice.getByText("A tab in “test” opens “old db”");
  await expect(warning).toBeHidden();
  await captureThemes(page, testInfo, "notice");
  await notice.getByText("Details").click();
  await expect(warning).toBeVisible();
  await captureThemes(page, testInfo, "notice-expanded");

  // Review opens the workspace's editor at its imported commands.
  await review.click();
  const section = page.locator(id("workspace-imported-items"));
  await expect(section).toBeInViewport();
  await expect(section).toContainText("make deploy");
  await captureThemes(page, testInfo, "review");

  // The workspace row says it waits until everything is confirmed.
  await page.evaluate(() =>
    (
      window.__visual.store.getState() as unknown as { setSidebarView: (v: string) => void }
    ).setSidebarView("workspaces")
  );
  await expect(page.locator(id("workspace-held-ws-1"))).toHaveAttribute(
    "aria-label",
    "Blocked · 2 imported commands or connections wait for your confirmation"
  );
  await expect(page.locator(id("workspace-held-ws-2"))).toHaveCount(0);
  await captureThemes(page, testInfo, "sidebar");
});
