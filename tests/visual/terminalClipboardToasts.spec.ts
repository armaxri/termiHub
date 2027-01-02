/**
 * #10233: the toasts a terminal copy or paste raises (`terminalClipboardFeedback.ts`).
 * They are the only answer to a copy or a paste, since the clipboard is outside
 * termiHub, so a review must see what they say and that they use the shared
 * toast look.
 *
 * Each toast is triggered the way the app triggers it, through the terminal
 * registry's copy/paste events and the command mark menu, with the clipboard
 * plugin's commands answered or rejected by the mock. One toast at a time,
 * over a terminal, at the default and the minimum window, in dark and light.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts terminalClipboardToasts --workers=1`.
 * The shots land in `test-results/screens/terminal-clipboard-toasts/`.
 */

import { expect, test, type Page } from "./visualTest";

import { boot, CAPTURE_THEMES, CAPTURE_WINDOWS, CaptureSet, id, settle } from "./captureKit";
import { VISUAL_SESSION_ID } from "./harness/interactionIds";
import { parkPointer } from "./parkPointer";

const STATES = {
  "no-command":
    "Copy the last command's output before any command finished: does it say why nothing was copied?",
  "copied-lines": "Copy the last command's output: does it say how much landed on the clipboard?",
  "copied-command": "Copy a command line from its mark's menu: is it clear the copy worked?",
  "read-failed": "A paste could not read the clipboard: is it clear nothing was pasted, and why?",
  "no-text":
    "A paste found no text on the clipboard (an image, copied files): is it clear why nothing was pasted?",
  "copy-selection-failed":
    "The clipboard refused a selection copy: is it clear nothing was copied, and why?",
} as const;

type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("terminal-clipboard-toasts", STATES);

// Three of the shots are failure toasts on purpose: they are what is reviewed.
test.use({ failureToastInShots: true });

test.beforeAll(() => CAPTURES.writeIndex());

const WRITE = "plugin:clipboard-manager|write_text";
const READ = "plugin:clipboard-manager|read_text";

const ESC = "\x1b";
const BEL = "\x07";
const osc = (body: string) => `${ESC}]133;${body}${BEL}`;
const PROMPT = "ana@build:~$ ";

/** Twelve lines of a command's output. */
const TWELVE_LINES = Array.from({ length: 12 }, (_, i) => `build/step-${i + 1}.log`).join("\r\n");

/** Print `text` in the terminal, as its session would. */
async function print(page: Page, text: string): Promise<void> {
  await page.evaluate(
    async ([sessionId, data]) => {
      await window.__visual.emit("terminal-output", { session_id: sessionId, data: btoa(data) });
    },
    [VISUAL_SESSION_ID, text]
  );
  await settle(page);
}

/** Make the mock reject clipboard command `cmd` with `error`, or answer it again (`null`). */
async function rejectClipboard(page: Page, cmd: string, error: string | null): Promise<void> {
  await page.evaluate(
    ([name, message]) => {
      const scenario = (window.__VISUAL_SCENARIO__ ??= {});
      const rejects = { ...(scenario.rejects ?? {}) };
      if (message === null) delete rejects[name];
      else rejects[name] = message;
      scenario.rejects = rejects;
    },
    [cmd, error] as const
  );
}

/** Send a terminal command event (`termihub:<name>`) to tab `tabId`, as a shortcut does. */
async function terminalEvent(page: Page, name: string, tabId: string): Promise<void> {
  await page.evaluate(
    ([event, tab]) => window.dispatchEvent(new CustomEvent(event, { detail: { tabId: tab } })),
    [`termihub:${name}`, tabId] as const
  );
}

/** Close every toast, so the next shot shows one. */
async function clearToasts(page: Page): Promise<void> {
  const toasts = page.locator("[data-sonner-toast]");
  await expect(async () => {
    const close = page.locator(".th-toast [data-close-button]");
    if ((await close.count()) > 0) await close.first().click({ timeout: 1000 });
    await expect(toasts).toHaveCount(0, { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
}

/** Wait for the one toast that says `text`, then shoot it. */
async function shootToast(
  page: Page,
  state: State,
  text: string,
  win: (typeof CAPTURE_WINDOWS)[number],
  theme: string
): Promise<void> {
  const toasts = page.locator("[data-sonner-toast]");
  await expect(toasts).toHaveCount(1);
  await expect(toasts.first()).toContainText(text);
  await parkPointer(page);
  await CAPTURES.shoot(page, state, win, theme, "[data-sonner-toast]");
  await clearToasts(page);
}

/** The harness with one connected local terminal; returns its tab id. */
async function openTerminal(page: Page, theme: string): Promise<string> {
  await boot(page, { terminal: true }, theme);
  if ((await page.locator("[data-testid^='tab-close-']").count()) === 0) {
    await page.locator(id("terminal-view-new-terminal")).click();
  }
  await page.locator(".xterm").last().waitFor();
  const testId = await page
    .locator("[data-testid^='tab-close-']")
    .first()
    .getAttribute("data-testid");
  await settle(page);
  return testId!.replace("tab-close-", "");
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`terminal clipboard toasts at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("each copy and paste toast, one at a time", async ({ page }) => {
        const tabId = await openTerminal(page, theme);
        await clearToasts(page);

        // No command has finished yet.
        await terminalEvent(page, "copy-last-command-output", tabId);
        await shootToast(page, "no-command", "No command has finished yet", win, theme);

        // A finished command with twelve lines of output.
        await print(
          page,
          `${osc("A")}${PROMPT}${osc("B")}ls build\r\n${osc("C")}${TWELVE_LINES}\r\n` +
            `${osc("D;0")}${osc("A")}${PROMPT}`
        );
        await terminalEvent(page, "copy-last-command-output", tabId);
        await shootToast(page, "copied-lines", "Copied 12 lines", win, theme);

        // Copy the command line from its mark's menu.
        await page.locator(".terminal-command-mark").first().click();
        await page.locator(id("command-mark-menu-copy-command")).click();
        await expect(page.locator(id("command-mark-menu"))).toBeHidden();
        await shootToast(page, "copied-command", "Copied the command", win, theme);

        // A paste that cannot read the clipboard.
        await rejectClipboard(page, READ, "The clipboard is in use by another app");
        await terminalEvent(page, "paste", tabId);
        await shootToast(page, "read-failed", "Couldn't read the clipboard", win, theme);

        // A paste that finds no text: arboard's error for an image or copied files.
        await rejectClipboard(
          page,
          READ,
          "The clipboard contents were not available in the requested format or the clipboard is empty."
        );
        await terminalEvent(page, "paste", tabId);
        await shootToast(page, "no-text", "The clipboard holds no text to paste", win, theme);
        await rejectClipboard(page, READ, null);

        // The clipboard refuses a selection copy (last: the selection stays).
        await rejectClipboard(page, WRITE, "The clipboard is in use by another app");
        await terminalEvent(page, "select-all", tabId);
        await terminalEvent(page, "copy-selection", tabId);
        await shootToast(page, "copy-selection-failed", "Couldn't copy selection", win, theme);
        await rejectClipboard(page, WRITE, null);
      });
    });
  }
}
