/**
 * #7901: the SSH keyboard-interactive dialog (#3371), where a server asks for
 * a one-time code or a password plus a code during sign-in. No visual spec
 * captured it, so a reviewer could not grade it. Two states: one OTP question,
 * and two questions (a masked password and a visible code) with the server's
 * instruction text. Each at the default and the minimum window, in dark and
 * light, audited for layout, with the text above the fields kept clear of the
 * first field label (#7910). #8843 quotes the server's text under "The server
 * says:" and adds a third state: a rejected code asked again, for a named
 * connection, with another prompt waiting. #9316: in every empty state
 * Continue is off and the footer says why.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts sshKeyboardInteractive --workers=1`.
 * The shots land in `test-results/screens/ssh-keyboard-interactive/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  store,
} from "./captureKit";
import type { SshKeyboardInteractivePromptPayload } from "../../app/src/types/sshKeyboardInteractive";

type State = "otp" | "password-and-code" | "retry";

const STATES: Record<State, string> = {
  otp: "My server asks for a one-time code: where do I type it?",
  "password-and-code": "My server asks for my password and a verification code: which goes where?",
  retry: "My code was wrong: does the dialog say so, and which connection is it for?",
};

const PROMPTS: Record<Exclude<State, "retry">, SshKeyboardInteractivePromptPayload> = {
  otp: {
    prompt_id: "visual-ki-otp",
    host: "bastion.example.com",
    port: 22,
    username: "ops",
    name: "",
    instructions: "",
    prompts: [{ prompt: "Verification code: ", echo: true }],
    round: 1,
    via: null,
    owner: null,
  },
  "password-and-code": {
    prompt_id: "visual-ki-two",
    host: "prod-db.internal.example.com",
    port: 2222,
    username: "deploy",
    name: "Duo two-factor login",
    instructions: "Enter your password, then the 6-digit code from your authenticator app.",
    prompts: [
      { prompt: "Password: ", echo: false },
      { prompt: "Verification code: ", echo: true },
    ],
    round: 1,
    via: null,
    owner: null,
  },
};

const DIALOG = "[role=dialog]";

const CAPTURES = new CaptureSet("ssh-keyboard-interactive", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

/**
 * #7910: the text above the fields (target line, then the server's
 * instructions when present) ends at least the modal field gap
 * (`--spacing-md`) above the first field's label, so the label never reads
 * as the end of the instruction sentence.
 */
async function expectTextClearOfFirstLabel(page: Page, above: string): Promise<void> {
  const gap = await page.evaluate(
    ({ aboveSel, fieldsSel }) => {
      const text = document.querySelector(aboveSel);
      const label = document.querySelector(`${fieldsSel} .ui-field__label`);
      if (!text || !label) throw new Error("missing instruction text or first field label");
      const probe = document.createElement("div");
      probe.style.height = "var(--spacing-md)";
      document.body.appendChild(probe);
      const token = probe.getBoundingClientRect().height;
      probe.remove();
      return {
        space: label.getBoundingClientRect().top - text.getBoundingClientRect().bottom,
        token,
      };
    },
    { aboveSel: id(above), fieldsSel: DIALOG }
  );
  expect(gap.token).toBeGreaterThan(0);
  expect(gap.space).toBeGreaterThanOrEqual(gap.token - 0.5);
}

/** #9316: with an empty answer, Continue is off and the footer says why. */
async function expectContinueOff(page: Page): Promise<void> {
  await expect(page.locator(id("kbd-interactive-submit"))).toHaveAttribute("aria-disabled", "true");
  await expect(page.locator(id("kbd-interactive-submit-reason"))).toHaveText(
    "Answer every field to continue."
  );
}

/** Raise the prompt as the backend does, and wait for the dialog. */
async function raise(page: Page, payload: SshKeyboardInteractivePromptPayload): Promise<void> {
  await page.evaluate((p) => window.__visual.emit("ssh-keyboard-interactive-prompt", p), payload);
  await page.locator(id("kbd-interactive-submit")).waitFor();
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`SSH keyboard-interactive prompt at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("one one-time code", async ({ page }) => {
        await boot(page, { populated: true }, theme);
        await raise(page, PROMPTS.otp);
        await expect(page.locator(id("kbd-interactive-target"))).toHaveText(
          "ops@bastion.example.com:22"
        );
        const code = page.locator(id("kbd-interactive-input-0"));
        await expect(code).toHaveAttribute("aria-label", "Verification code");
        await expect(code).toBeFocused();
        await expect(page.locator(id("kbd-interactive-input-1"))).toHaveCount(0);
        await expectTextClearOfFirstLabel(page, "kbd-interactive-target");
        await expectContinueOff(page);
        await restPointer(page);
        await CAPTURES.shoot(page, "otp", win, theme, DIALOG);
      });

      test("a password and a code", async ({ page }) => {
        await boot(page, { populated: true }, theme);
        await raise(page, PROMPTS["password-and-code"]);
        await expect(page.locator(id("kbd-interactive-server-label"))).toHaveText(
          "The server says:"
        );
        await expect(page.locator(id("kbd-interactive-name"))).toHaveText("Duo two-factor login");
        await expect(page.locator(id("kbd-interactive-instructions"))).toHaveText(
          PROMPTS["password-and-code"].instructions
        );
        // The password is masked, the code is not.
        await expect(page.locator(id("kbd-interactive-input-0"))).toHaveAttribute(
          "type",
          "password"
        );
        await expect(page.locator(id("kbd-interactive-input-1"))).not.toHaveAttribute(
          "type",
          "password"
        );
        await expectTextClearOfFirstLabel(page, "kbd-interactive-server");
        await expectContinueOff(page);
        await restPointer(page);
        await CAPTURES.shoot(page, "password-and-code", win, theme, DIALOG);
      });

      test("a rejected code asked again", async ({ page }) => {
        await boot(page, { populated: true }, theme);
        const tabId = (await store(page, "addTab", "prod-db", "ssh", {
          type: "ssh",
          config: { host: "bastion.example.com", port: 22, username: "ops" },
        })) as string;
        const first = { ...PROMPTS.otp, owner: `${tabId}:0` };
        await raise(page, first);
        await page.locator(id("kbd-interactive-input-0")).fill("000000");
        await page.locator(id("kbd-interactive-submit")).click();
        await raise(page, { ...first, prompt_id: "visual-ki-otp-2", round: 2 });
        await page.evaluate(
          (p) => window.__visual.emit("ssh-keyboard-interactive-prompt", p),
          PROMPTS["password-and-code"]
        );
        await expect(page.locator(id("kbd-interactive-connection"))).toHaveText(
          "Connection: prod-db"
        );
        await expect(page.locator(id("kbd-interactive-round"))).toHaveText(
          "That answer was not accepted. Try again."
        );
        await expect(page.locator(id("kbd-interactive-queue"))).toHaveText("1 more prompt waiting");
        await expect(page.locator(id("kbd-interactive-input-0"))).toHaveValue("");
        await expectTextClearOfFirstLabel(page, "kbd-interactive-queue");
        await expectContinueOff(page);
        await restPointer(page);
        await CAPTURES.shoot(page, "retry", win, theme, DIALOG);
      });
    });
  }
}
