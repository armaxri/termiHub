/**
 * #8667: the file editor's status-bar items — indentation, encoding, line
 * endings and language — are one menu each, with the current value ticked
 * (indentation too since #8718, in the bar's own words).
 * The shots show an open editor tab (#10115) with its status in the bar, each menu open, a mixed
 * file's "Mixed" line endings with the offer to convert, and a read-only
 * (non-UTF-8) file: its encoding menu offers a UTF-8 copy (#10305), its
 * line-ending choices are disabled with the reason. Each at the
 * default and the minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts editorStatusMenus --workers=1`.
 * The shots land in `test-results/screens/editor-status/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "./visualTest";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  clickStatusItem,
  id,
} from "./captureKit";

const STATES = {
  bar: "An editor tab is open: can I read its position, indentation, encoding, line endings and language?",
  "indent-menu": "How is this file indented, and how do I switch to tabs or another size?",
  "encoding-menu": "Which encoding was the file read as, and what does a save write?",
  "encoding-readonly":
    "A file that isn't UTF-8 is read-only: does the menu name the way to keep my edits, a UTF-8 copy?",
  "eol-menu": "Which line endings does a save write, and how do I switch them?",
  "eol-mixed": "The file mixes LF and CRLF: does the bar say so, and can I convert it?",
  "eol-readonly":
    "A file that isn't UTF-8 is read-only: are the line-ending choices off, and is it clear why?",
  "language-menu": "Which language is this file shown as, and can I keep it for every *.conf file?",
} as const;

const CAPTURES = new CaptureSet("editor-status", STATES);

/** An editor's status as FileEditor pushes it (#8661, #8667). */
function editorStatus(overrides: Record<string, unknown> = {}) {
  return {
    line: 3,
    column: 5,
    language: "ini",
    availableLanguages: [
      { id: "plaintext", name: "Plain Text" },
      { id: "ini", name: "INI" },
      { id: "json", name: "JSON" },
      { id: "shell", name: "Shell Script" },
      { id: "yaml", name: "YAML" },
    ],
    eol: "LF",
    tabSize: 4,
    insertSpaces: true,
    encoding: "UTF-8 with BOM",
    encodingEditable: true,
    mixedEol: false,
    fileName: "nginx.conf",
    ...overrides,
  };
}

test.beforeAll(() => CAPTURES.writeIndex());

const NGINX = [
  "server {",
  "    listen 80;",
  "    server_name build.example.com;",
  "    root /var/www/build;",
  "}",
].join("\n");

/**
 * Open an editor tab (an unsaved scratch `nginx.conf`), so the menus are shot
 * beside the tab they belong to (#10115), not over an empty window.
 */
async function openEditorTab(page: Page): Promise<void> {
  await page.evaluate((content) => {
    const store = window.__visual.store.getState() as unknown as {
      openScratchEditorTab(title: string, fileName: string, content: string): void;
    };
    store.openScratchEditorTab("nginx.conf", "nginx.conf", content);
  }, NGINX);
  await expect(page.locator(".file-editor .monaco-editor").first()).toBeVisible();
  await expect(page.locator(id("file-editor-save"))).toBeVisible();
}

/** Show `status` in the bar, as a focused editor tab does. */
async function showStatus(page: Page, status: Record<string, unknown>): Promise<void> {
  await page.evaluate((s) => {
    window.__visual.store.getState().setEditorStatus(s as never);
  }, status);
  await expect(page.locator(id("status-bar-language"))).toBeAttached();
}

/**
 * Open the status-bar menu behind `trigger` and wait for `row`. At the minimum
 * window some items sit behind "N more"; they are reached through it.
 */
async function openMenu(page: Page, trigger: string, row: string): Promise<void> {
  await clickStatusItem(page, trigger);
  await expect(page.locator(id(row))).toBeVisible();
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`editor status menus at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("each status item opens its menu with the current value ticked", async ({ page }) => {
        await boot(page, {}, theme);
        await openEditorTab(page);

        await showStatus(page, editorStatus());
        await CAPTURES.shoot(page, "bar", win, theme, "body");

        await expect(page.locator(id("status-bar-tab-size"))).toHaveText("Spaces: 4");
        await openMenu(page, "status-bar-tab-size", "indent-spaces-4");
        await expect(page.locator(id("indent-spaces-4"))).toHaveAttribute("aria-checked", "true");
        await expect(page.locator(id("indent-spaces-4"))).toHaveText("Spaces: 4");
        await expect(page.locator(id("indent-tabs-4"))).toHaveAttribute("aria-checked", "false");
        await CAPTURES.shoot(page, "indent-menu", win, theme, "body");
        await page.keyboard.press("Escape");

        await openMenu(page, "status-bar-encoding", "encoding-current");
        await expect(page.locator(id("encoding-current"))).toHaveAttribute("aria-checked", "true");
        await CAPTURES.shoot(page, "encoding-menu", win, theme, "body");
        await page.keyboard.press("Escape");

        await openMenu(page, "status-bar-eol", "eol-lf");
        await expect(page.locator(id("eol-lf"))).toHaveAttribute("aria-checked", "true");
        await CAPTURES.shoot(page, "eol-menu", win, theme, "body");
        await page.keyboard.press("Escape");

        await openMenu(page, "status-bar-language", "lang-ini");
        await expect(page.locator(id("lang-ini"))).toHaveAttribute("aria-checked", "true");
        await expect(page.locator(id("lang-always-open"))).toHaveText("Always open *.conf as INI");
        await CAPTURES.shoot(page, "language-menu", win, theme, "body");
        await page.keyboard.press("Escape");

        await showStatus(page, editorStatus({ mixedEol: true, eol: "CRLF", encoding: "UTF-8" }));
        await expect(page.locator(id("status-bar-eol"))).toHaveText("Mixed");
        await openMenu(page, "status-bar-eol", "eol-crlf");
        await CAPTURES.shoot(page, "eol-mixed", win, theme, "body");
        await page.keyboard.press("Escape");

        await showStatus(
          page,
          editorStatus({
            encoding: "Windows-1252",
            encodingEditable: false,
            fileName: "legacy.conf",
          })
        );
        await openMenu(page, "status-bar-eol", "eol-lf");
        await expect(page.locator(id("eol-lf"))).toHaveAttribute("aria-disabled", "true");
        await CAPTURES.shoot(page, "eol-readonly", win, theme, "body");
        await page.keyboard.press("Escape");

        // No entry that can never be enabled; the one way to keep edits is named (#10305).
        await openMenu(page, "status-bar-encoding", "encoding-save-utf8");
        await expect(page.locator(id("encoding-save-utf8"))).not.toHaveAttribute(
          "aria-disabled",
          "true"
        );
        await expect(page.locator(id("encoding-save-utf8"))).toContainText("Save a UTF-8 copy…");
        await expect(page.getByText("Reopen with another encoding")).toHaveCount(0);
        await CAPTURES.shoot(page, "encoding-readonly", win, theme, "body");
      });
    });
  }
}
