/**
 * #6967: "Copy public key" and "Generate new key…" under the SSH connection
 * editor's Key path field, the Generate dialog with a passphrase and its
 * strength hint, the dialog's result with the new public key, and the refusal
 * to write over an existing key file (#10129). Each at the
 * default and the minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts sshKeyGeneration --workers=1`.
 * The shots land in `test-results/screens/ssh-key-generation/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "./visualTest";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  store,
} from "./captureKit";
import { EDITOR_PICKER_CONNECTIONS } from "./harness/editorPickers";
import type { VisualScenario } from "./harness/mockBackend";

const EDITOR = '.connection-editor:not([style*="display: none"])';
const DIALOG = "[role=dialog]";
const KEY = "/home/visual/.ssh/id_ed25519_termihub";
const PUBLIC_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIM7rQ0Qe8bq3Yk2c9VbW0x1Lr3yA5sTn4pZf6uJd2hKe visual@build-laptop";

const STATES = {
  "key-actions": "Set up key auth: can I copy a key's public half or make a new key from here?",
  "copied-public": "Copy the picked key's public half: is it clear it is on the clipboard?",
  "generate-form": "Make a new key with a passphrase: where it goes, how strong, what comment.",
  "generate-done":
    "The key is made: which file, its public key, how to copy it, and that its passphrase is not saved.",
  "generate-file-exists":
    "A key file is already there: is it clear nothing was overwritten and what to do instead?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("ssh-key-generation", STATES);

const SCENARIO: VisualScenario = {
  editorPickers: true,
  credentialStore: { mode: "master_password", status: "unlocked" },
  answers: {
    ssh_keygen_defaults: { path: KEY, comment: "visual@build-laptop" },
    generate_ssh_key: {
      privateKeyPath: KEY,
      publicKeyPath: `${KEY}.pub`,
      publicKey: PUBLIC_KEY,
      fingerprint: "SHA256:q3Vb0rWn2l9cE5d0mKz8yX1hJt4uPs7aGf6NiLo2Rk0",
    },
    read_ssh_public_key: PUBLIC_KEY,
  },
};

/** The backend refuses to write over an existing key file (#6967, #10129). */
const FILE_EXISTS_SCENARIO: VisualScenario = {
  ...SCENARIO,
  answers: Object.fromEntries(
    Object.entries(SCENARIO.answers ?? {}).filter(([cmd]) => cmd !== "generate_ssh_key")
  ),
  rejects: {
    generate_ssh_key: `${KEY} already exists. Choose another name; termiHub never overwrites a key.`,
  },
};

test.beforeAll(() => CAPTURES.writeIndex());

/** Open the key-auth SSH connection and bring its key actions into view. */
async function openEditor(page: Page, theme: string, scenario = SCENARIO): Promise<void> {
  await boot(page, scenario, theme);
  await store(page, "openConnectionEditorTab", EDITOR_PICKER_CONNECTIONS.key);
  const generate = page.locator(`${EDITOR} [data-testid$=key-path-generate]`);
  await generate.waitFor();
  await generate.scrollIntoViewIfNeeded();
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`ssh key generation at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("key actions, copy and the generate dialog", async ({ page }) => {
        await openEditor(page, theme);
        const editor = page.locator(EDITOR);
        // Off with a reason (#9319): one line under the row says why.
        await expect(editor.locator("[data-testid$=key-path-copy-public]")).toHaveAttribute(
          "aria-disabled",
          "true"
        );
        const reason = editor.locator("[data-testid$=key-path-actions-reason]");
        await expect(reason).toHaveText(
          "Pick a key file or generate a new one to copy or install its public key."
        );
        await reason.scrollIntoViewIfNeeded();
        await restPointer(page);
        await CAPTURES.shoot(page, "key-actions", win, theme, EDITOR);

        // Pick ~/.ssh/id_ed25519 from the key list (it closes on the pick).
        await editor.locator("[data-testid$=key-path-input]").focus();
        await editor
          .locator("[data-testid$=key-path-dropdown] [role=option]")
          .first()
          .dispatchEvent("mousedown");
        await expect(editor.locator("[data-testid$=key-path-dropdown]")).toHaveCount(0);
        await editor.locator("[data-testid$=key-path-copy-public]").click();
        // The one success wording of every Copy public key (#8650).
        await expect(editor.locator("[data-testid$=key-path-copy-status]")).toHaveText(
          "Public key copied. Add it to the server's ~/.ssh/authorized_keys."
        );
        await restPointer(page);
        await CAPTURES.shoot(page, "copied-public", win, theme, EDITOR);

        await editor.locator("[data-testid$=key-path-generate]").click();
        await expect(page.locator(id("generate-ssh-key-path"))).toHaveValue(KEY);
        await page.locator(id("generate-ssh-key-passphrase")).fill("correct horse battery");
        await page.locator(id("generate-ssh-key-confirm")).fill("correct horse battery");
        await expect(page.locator(id("generate-ssh-key-strength"))).toBeVisible();
        await restPointer(page);
        await CAPTURES.shoot(page, "generate-form", win, theme, DIALOG);

        await page.locator(id("generate-ssh-key-submit")).click();
        await expect(page.locator(id("generate-ssh-key-public"))).toHaveValue(PUBLIC_KEY);
        await restPointer(page);
        // The passphrase goes to the connection and is not saved unless asked:
        // the real SSH schema has a Save credentials box, so the opt-in shows
        // (#7075, #10057).
        const note = page.locator(id("generate-ssh-key-passphrase-note"));
        await expect(note).toContainText("not saved");
        await expect(page.locator(id("generate-ssh-key-save-passphrase"))).toBeVisible();
        await CAPTURES.shoot(page, "generate-done", win, theme, DIALOG);

        await page.locator(id("generate-ssh-key-done")).click();
        await expect(editor.locator("[data-testid$=key-path-input]")).toHaveValue(KEY);
      });

      test("generating over an existing key file says it was not overwritten", async ({ page }) => {
        await openEditor(page, theme, FILE_EXISTS_SCENARIO);
        await page.locator(`${EDITOR} [data-testid$=key-path-generate]`).click();
        await expect(page.locator(id("generate-ssh-key-path"))).toHaveValue(KEY);
        await page.locator(id("generate-ssh-key-submit")).click();
        // The refusal is the Key file field's own error (#10166), with focus on it.
        const keyFile = page.locator(id("generate-ssh-key-path"));
        await expect(keyFile).toHaveAttribute("aria-invalid", "true");
        await expect(keyFile).toBeFocused();
        await expect(page.locator("#generate-ssh-key-form")).toContainText(
          "termiHub never overwrites a key"
        );
        await expect(page.locator(id("generate-ssh-key-error"))).toHaveCount(0);
        await expect(page.locator(id("generate-ssh-key-public"))).toHaveCount(0);
        await restPointer(page);
        await CAPTURES.shoot(page, "generate-file-exists", win, theme, DIALOG);
      });
    });
  }
}
