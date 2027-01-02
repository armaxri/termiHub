/**
 * #10235: a session that was never saved is fixed and saved in the real
 * connection editor, prefilled from its config, never a second hand-built
 * form.
 *
 * - Recent ▸ Save as new connection… opens the editor with host, user, port, auth
 *   method and key path filled in.
 * - A failed quick connect offers "Edit as connection…" where a saved
 *   connection offers Edit connection; it opens the same prefilled editor.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts saveAsRealEditor --workers=1`.
 * The shots land in `test-results/screens/save-as-real-editor/`.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { parkPointer } from "./parkPointer";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "save-as-real-editor");
const id = (testId: string) => `[data-testid="${testId}"]`;
/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const EDITOR = '.connection-editor:not([style*="display: none"])';
const OVERLAY =
  "[data-testid=terminal-connection-overlay]:not(.terminal-connection-overlay--hidden)";

const KEYED_SSH = {
  host: "badkey.example",
  port: 2222,
  username: "admin",
  authMethod: "key",
  keyPath: "~/.ssh/id_work",
};

const HISTORY = [
  {
    dedupKey: "ssh:admin@badkey.example:2222",
    title: "admin@badkey.example",
    connectionType: "ssh",
    config: { type: "ssh", config: KEYED_SSH },
    firstUsed: Date.parse("2026-12-30T10:00:00Z"),
    lastUsed: Date.parse("2027-01-01T10:00:00Z"),
    useCount: 3,
    pinned: false,
    promoted: false,
  },
];

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await page.waitForTimeout(100);
}

async function boot(page: Page): Promise<void> {
  const scenario: VisualScenario = {
    connectOverlay: true,
    builtinTypes: true,
    answers: { get_session_history: HISTORY },
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await settle(page);
}

async function showRecent(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== "recent-sessions" || state.sidebarCollapsed) {
      state.setSidebarView("recent-sessions");
    }
  });
  await page.locator(id("recent-sessions-list")).waitFor();
}

async function shoot(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  await parkPointer(page);
  await settle(page);
  const file = join(DIR, `${name}.png`);
  await page.screenshot({ path: file });
  await testInfo.attach(name, { path: file, contentType: "image/png" });
}

/** The prefilled editor shows the session's target, auth method and key path. */
async function expectPrefilledEditor(page: Page): Promise<void> {
  const editor = page.locator(EDITOR);
  await expect(editor.locator(id("field-host"))).toHaveValue("badkey.example");
  await expect(editor.locator(id("field-port"))).toHaveValue("2222");
  await expect(editor.locator(id("field-username"))).toHaveValue("admin");
  await expect(editor.getByRole("combobox", { name: "Method" })).toHaveText(/SSH key/);
  await expect(editor.getByRole("combobox", { name: "Key path" })).toHaveValue("~/.ssh/id_work");
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of ["dark", "light"] as const) {
    test(`Recent ▸ Save as new connection… opens the real editor, prefilled (${size}, ${theme})`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await boot(page);
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await showRecent(page);
      const row = page.locator(id("recent-session-ssh:admin@badkey.example:2222"));
      await row.click({ button: "right" });
      const save = page.locator(id("recent-session-menu-save-ssh:admin@badkey.example:2222"));
      // The palette's and the searches' own words (#10297).
      await expect(save).toHaveText("Save as new connection…");
      await save.click();
      await expect(page.locator(id("save-as-connection-dialog"))).toHaveCount(0);
      await expectPrefilledEditor(page);
      await shoot(page, `recent-save-as-${size}-${theme}`, testInfo);
    });

    test(`a failed quick connect offers Edit as connection… (${size}, ${theme})`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await boot(page);
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await page.evaluate(() => {
        window.__VISUAL_HOLD_CONNECT__ = false;
      });
      // A quick connect: no saved connection behind the tab.
      await page.evaluate(
        (config) =>
          window.__visual.store
            .getState()
            .addTab("admin@badkey.example", "ssh", config, { contentType: "terminal" }),
        { type: "ssh", config: KEYED_SSH }
      );
      const edit = page.locator(`${OVERLAY} ${id("terminal-connection-edit-btn")}`);
      await expect(page.locator(`${OVERLAY} .ui-content-overlay__heading`)).toHaveText(
        "SSH key file not found"
      );
      await expect(edit).toHaveText("Edit as connection…");
      await expect(edit).toHaveClass(/ui-btn--primary/);
      await shoot(page, `failure-edit-as-connection-${size}-${theme}`, testInfo);

      await edit.click();
      await expectPrefilledEditor(page);
      // It opens on the field the failure points at, as Edit connection does.
      await expect(page.locator(EDITOR).getByRole("combobox", { name: "Key path" })).toBeFocused();
      await shoot(page, `failure-editor-${size}-${theme}`, testInfo);
    });
  }
}
