/**
 * #6769: the terminal text size chip ("Text N px") and the status-bar interface
 * size chip ("Interface N %"), driven the way a German keyboard drives them.
 *
 * The keys are synthetic KeyboardEvents with the real German QWERTZ `key`/`code`
 * pairs, sent to the focused terminal: Ctrl++ is the unshifted "+" key (code
 * BracketRight), Ctrl+Shift++ types "*" on it, and Ctrl+Shift+0 types "=" (Cmd on
 * macOS). Both chips are checked in the dark and light themes at 800x600: shown,
 * not cut, inside their surface, and screenshotted to screens/size-chips/ for
 * review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "size-chips");
const THEMES = ["dark", "light"] as const;

test.use({ viewport: { width: 800, height: 600 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot the app with one local terminal tab; returns the terminal's selector. */
async function boot(page: Page): Promise<string> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  const tabId = await page.evaluate(
    () =>
      window.__visual.store
        .getState()
        .addTab(
          "Sizes",
          "local",
          { type: "local", config: {} },
          { contentType: "terminal" }
        ) as string
  );
  const terminal = `[data-testid="terminal-renderer-${tabId}"]`;
  await page.locator(`${terminal} .xterm-helper-textarea`).waitFor({ state: "attached" });
  // Hold the text size chip up: it hides itself 1.2 s after the last press, and
  // the screenshots must not race that timer.
  await page.evaluate(async () => {
    const { installClock } = await import("/app/src/utils/clock.ts");
    const { TERMINAL_TEXT_SIZE_INDICATOR_MS } =
      await import("/app/src/components/Terminal/TerminalTextSizeIndicator.tsx");
    installClock({
      setTimeout: (callback, ms) =>
        ms === TERMINAL_TEXT_SIZE_INDICATOR_MS
          ? (0 as unknown as ReturnType<typeof setTimeout>)
          : globalThis.setTimeout(callback as () => void, ms),
    });
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return terminal;
}

/** Press a German-layout key on the focused terminal, as the browser reports it. */
async function pressGerman(
  page: Page,
  terminal: string,
  code: string,
  key: string,
  shift: boolean
): Promise<void> {
  await page.evaluate(
    ({ terminal, code, key, shift }) => {
      const target = document.querySelector<HTMLTextAreaElement>(
        `${terminal} .xterm-helper-textarea`
      )!;
      target.focus();
      const mac = navigator.userAgent.includes("Macintosh");
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          code,
          key,
          shiftKey: shift,
          ctrlKey: !mac,
          metaKey: mac,
          bubbles: true,
          cancelable: true,
          composed: true,
        })
      );
    },
    { terminal, code, key, shift }
  );
  await settle(page);
}

/** Whether a chip shows its whole text inside `container`'s box. */
async function chipFit(page: Page, chip: string, container: string) {
  return page.evaluate(
    ({ chip, container }) => {
      const el = document.querySelector<HTMLElement>(chip)!;
      const box = document.querySelector<HTMLElement>(container)!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const cut = Array.from(el.querySelectorAll<HTMLElement>("*"))
        .concat(el)
        .some(
          (e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== "visible"
        );
      return {
        inside:
          r.left >= box.left - 0.5 &&
          r.right <= box.right + 0.5 &&
          r.top >= box.top - 0.5 &&
          r.bottom <= box.bottom + 0.5,
        cut,
      };
    },
    { chip, container }
  );
}

test("German keys drive the text size and interface size chips, dark and light", async ({
  page,
}, testInfo) => {
  const terminal = await boot(page);
  const interfaceChip = page.locator(
    "[data-testid=status-bar] [data-testid=interface-size-status]"
  );

  // Ctrl++ (the unshifted German "+" key) twice: the terminal text grows by 2 px.
  await pressGerman(page, terminal, "BracketRight", "+", false);
  const first = page.locator("[data-testid=terminal-text-size-indicator]");
  // #8498: off the setting's size, the chip names the reset shortcut too.
  await expect(first).toHaveText(/^Text \d+ px · (Cmd|Ctrl)\+0 resets$/);
  const before = Number((await first.textContent())!.match(/\d+/)![0]);
  await pressGerman(page, terminal, "BracketRight", "+", false);
  await expect(first).toHaveText(new RegExp(`^Text ${before + 1} px · `));

  // Ctrl+Shift++ types "*" on German: it increases the interface size (#6769).
  await expect(interfaceChip).toHaveCount(0);
  await pressGerman(page, terminal, "BracketRight", "*", true);
  await expect(interfaceChip).toHaveText("Interface 110 %");
  await expect(first).toBeVisible();

  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);

    const text = await chipFit(page, "[data-testid=terminal-text-size-indicator]", terminal);
    expect(text, `${theme}: text size chip`).toEqual({ inside: true, cut: false });
    const iface = await chipFit(
      page,
      "[data-testid=status-bar] [data-testid=interface-size-status]",
      "[data-testid=status-bar]"
    );
    expect(iface, `${theme}: interface size chip`).toEqual({ inside: true, cut: false });

    for (const [name, locator] of [
      ["window", page.locator("body")],
      ["text-chip", first],
      ["interface-chip", interfaceChip],
    ] as const) {
      const file = join(DIR, `${name}-${theme}.png`);
      await locator.screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
    }
  }

  // Ctrl+Shift+0 types "=" on German: it resets the interface size, the chip goes.
  await pressGerman(page, terminal, "Digit0", "=", true);
  await expect(interfaceChip).toHaveCount(0);
});
