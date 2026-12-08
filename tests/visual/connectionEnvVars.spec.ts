/**
 * #6995: a connection's environment variables use the workspace editor's rows —
 * labelled Name and Value fields, an error under an invalid or duplicate name,
 * the secret-name warning, the plain-text note and, for a local shell, which
 * value wins over a workspace variable. Each at the default and the minimum
 * window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts connectionEnvVars --workers=1`.
 * The shots land in `test-results/screens/connection-env-vars/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "@playwright/test";

import { boot, CAPTURE_THEMES, CAPTURE_WINDOWS, CaptureSet, id, store } from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";

/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const EDITOR = '.connection-editor:not([style*="display: none"])';

const local = (name: string, envVars: { key: string; value: string }[]) => ({
  id: `Work/${name}`,
  name,
  folderId: "Work",
  config: { type: "local", config: { shell: "zsh", envVars } },
});

const VALID = local("Project shell", [
  { key: "STAGE", value: "dev" },
  { key: "PATH_EXTRA", value: "/opt/tools/bin" },
]);
const PROBLEMS = local("Messy shell", [
  { key: "STAGE", value: "dev" },
  { key: "MY VAR", value: "x" },
  { key: "STAGE", value: "prod" },
  { key: "GITHUB_TOKEN", value: "ghp_example" },
]);

const STATES = {
  valid:
    "A local shell's saved environment variables: are the rows labelled, and does it say they are stored in plain text and override workspace variables?",
  problems:
    "Variables with an invalid name, a duplicate and a secret-looking name: is each problem said on its own row?",
} as const;

const CAPTURES = new CaptureSet("connection-env-vars", STATES);

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  extraConnections: [VALID, PROBLEMS],
};

test.beforeAll(() => CAPTURES.writeIndex());

/** Open a seeded connection's editor, scrolled to its environment variables. */
async function openEditor(page: Page, connectionId: string): Promise<void> {
  await store(page, "openConnectionEditorTab", connectionId);
  const field = page.locator(`${EDITOR} ${id("dynamic-field-envVars")}`);
  await field.waitFor();
  await field.evaluate((el) => el.scrollIntoView({ block: "center" }));
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`connection env vars at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("valid list and per-row problems", async ({ page }) => {
        await boot(page, SCENARIO, theme);

        await openEditor(page, VALID.id);
        await expect(page.locator(`${EDITOR} ${id("field-envVars-key-1")}`)).toHaveValue(
          "PATH_EXTRA"
        );
        await expect(page.locator(`${EDITOR} ${id("field-envVars-field-note")}`)).toContainText(
          "Overrides a workspace variable"
        );
        await CAPTURES.shoot(page, "valid", win, theme, EDITOR);

        await openEditor(page, PROBLEMS.id);
        await expect(page.locator(`${EDITOR} ${id("field-envVars-error-1")}`)).toContainText(
          "letters, digits"
        );
        await expect(page.locator(`${EDITOR} ${id("field-envVars-error-2")}`)).toContainText(
          "Duplicate"
        );
        await CAPTURES.shoot(page, "problems", win, theme, EDITOR);
      });
    });
  }
}
