/**
 * #7076: "Install on server…" next to Copy public key in the SSH connection
 * editor: the password prompt, then each result the server can give —
 * installed, already installed, a failure with the server's reason, a
 * host without a POSIX shell (Copy public key as the fallback), a wrong
 * password and a server that takes no password sign-in (#10127, #10129). Each at the
 * default and the minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts sshKeyInstall --workers=1`.
 * The shots land in `test-results/screens/ssh-key-install/`, named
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
const PUBLIC_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIM7rQ0Qe8bq3Yk2c9VbW0x1Lr3yA5sTn4pZf6uJd2hKe visual@build-laptop";

const STATES = {
  "install-prompt": "Install the key on the server: which server, which key, what password?",
  "install-done": "The key was installed: is it clear what happened and what to do next?",
  "install-already": "The key was already there: is it clear nothing changed?",
  "install-failed": "The server refused: is the reason readable and is the next step clear?",
  "install-no-shell": "A Windows server cannot run the install: is the fallback clear?",
  "install-wrong-password":
    "The server rejected the password: is it clear to type it again, and where?",
  "install-password-refused":
    "The server takes no password sign-in: is it clear no password helps, and what to do instead?",
} as const;
type State = keyof typeof STATES;
type ResultState = Exclude<State, "install-prompt">;

const CAPTURES = new CaptureSet<State>("ssh-key-install", STATES);

/** What `ssh_install_public_key` answers for each result state. */
const OUTCOMES: Partial<Record<ResultState, unknown>> = {
  "install-done": { kind: "installed" },
  "install-already": { kind: "alreadyInstalled" },
  "install-failed": {
    kind: "failed",
    reason:
      "~/.ssh/authorized_keys could not be written on the server. sh: .ssh/authorized_keys: Read-only file system",
  },
  "install-no-shell": { kind: "noPosixShell" },
};

/** What `ssh_install_public_key` rejects with for each failed sign-in (#10127). */
const REJECTIONS: Partial<Record<ResultState, unknown>> = {
  "install-wrong-password": {
    code: "auth_failed",
    message: "Authentication failed",
    details: null,
  },
  "install-password-refused": {
    code: "auth_failed",
    message: "Authentication failed",
    details: { authFailure: { reason: "methodNotOffered", acceptedMethods: ["publickey"] } },
  },
};

const RESULT_STATES = [...Object.keys(OUTCOMES), ...Object.keys(REJECTIONS)] as ResultState[];

function scenario(state: ResultState): VisualScenario {
  const rejection = REJECTIONS[state];
  return {
    editorPickers: true,
    credentialStore: { mode: "master_password", status: "unlocked" },
    answers: {
      read_ssh_public_key: PUBLIC_KEY,
      ...(rejection ? {} : { ssh_install_public_key: OUTCOMES[state] }),
    },
    ...(rejection ? { rejects: { ssh_install_public_key: rejection } } : {}),
  };
}

/** Open the key-auth SSH connection, pick a key and open Install on server. */
async function openInstall(page: Page, theme: string, state: ResultState): Promise<void> {
  await boot(page, scenario(state), theme);
  await store(page, "openConnectionEditorTab", EDITOR_PICKER_CONNECTIONS.key);
  const editor = page.locator(EDITOR);
  const input = editor.locator("[data-testid$=key-path-input]");
  await input.waitFor();
  await input.scrollIntoViewIfNeeded();
  await input.focus();
  await editor
    .locator("[data-testid$=key-path-dropdown] [role=option]")
    .first()
    .dispatchEvent("mousedown");
  await expect(editor.locator("[data-testid$=key-path-dropdown]")).toHaveCount(0);
  await editor.locator("[data-testid$=key-path-install]").click();
  await expect(page.locator(id("install-ssh-key-target"))).toContainText(
    "ci@build-agent.example.com"
  );
  await page.locator(id("install-ssh-key-password")).fill("visual-only-password");
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`ssh key install at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      for (const state of RESULT_STATES) {
        test(state, async ({ page }) => {
          await openInstall(page, theme, state);
          if (state === "install-done") {
            await restPointer(page);
            await CAPTURES.shoot(page, "install-prompt", win, theme, DIALOG);
          }
          await page.locator(id("install-ssh-key-submit")).click();
          if (state === "install-wrong-password") {
            // The prompt stays, the field asks again (#10127).
            await expect(page.locator(id("install-ssh-key-password"))).toHaveAttribute(
              "aria-invalid",
              "true"
            );
            await expect(page.locator(id("install-ssh-key-result"))).toHaveCount(0);
          } else {
            await expect(page.locator(id("install-ssh-key-outcome"))).toBeVisible();
          }
          if (state === "install-password-refused") {
            await expect(page.locator(id("install-ssh-key-copy"))).toHaveClass(/ui-btn--primary/);
          }
          if (state === "install-no-shell") {
            await page.locator(id("install-ssh-key-copy")).click();
            await expect(page.locator(id("install-ssh-key-copy-status"))).toBeVisible();
          }
          await restPointer(page);
          await CAPTURES.shoot(page, state, win, theme, DIALOG);
        });
      }
    });
  }
}

test.beforeAll(() => CAPTURES.writeIndex());
