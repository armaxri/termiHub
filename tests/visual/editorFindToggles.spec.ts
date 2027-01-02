/**
 * Editor find's option toggles look like the terminal find bar's (#10308).
 *
 * The editor keeps Monaco's own Find/Replace widget, but its Match case, Match
 * whole word and Use regular expression toggles take the terminal find bar's
 * colours: off, the secondary text on no fill; under the pointer, the hover
 * fill and the primary text; pressed, the tertiary fill, the primary text and
 * the secondary-button border (hover fill under the pointer). Each state is
 * read from the rendered terminal toggle and the rendered Monaco toggle in the
 * same page and theme, and must match. The captures land in
 * screens/editor-find-toggles/ beside the terminal bar's, for human review.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import { parkPointer } from "./parkPointer";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "editor-find-toggles");
const BAR = ".terminal-search-bar";
const SAMPLE = ["$ make deploy", "error: upstream timed out", "retrying"].join("\n");

/** The toggle pairs: the terminal bar's label, Monaco's toggle icon class. */
const TOGGLES = [
  { terminal: "Match case", monaco: "codicon-case-sensitive" },
  { terminal: "Match whole word", monaco: "codicon-whole-word" },
  { terminal: "Use regular expression", monaco: "codicon-regex" },
] as const;

interface Look {
  bg: string;
  fg: string;
  border: string;
}

/** What the browser resolved for `el`: fill, icon colour, border colour. */
async function look(el: Locator, iconPseudo: boolean): Promise<Look> {
  return el.evaluate((node, pseudo) => {
    const s = getComputedStyle(node);
    const icon = pseudo ? getComputedStyle(node, "::before") : s;
    // A transparent border draws nothing, whatever its base colour.
    const border = parseFloat(s.borderTopWidth) === 0 ? "rgba(0, 0, 0, 0)" : s.borderTopColor;
    return { bg: s.backgroundColor, fg: icon.color, border };
  }, iconPseudo);
}

/** Poll `el`'s look until it is steady (no transition under way). */
async function steadyLook(page: Page, el: Locator, iconPseudo: boolean): Promise<Look> {
  let last = await look(el, iconPseudo);
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(60);
    const next = await look(el, iconPseudo);
    if (JSON.stringify(next) === JSON.stringify(last)) return next;
    last = next;
  }
  return last;
}

/** The terminal toggle's look off, hovered, pressed and pressed+hovered. */
async function terminalLooks(page: Page, label: string): Promise<Look[]> {
  const toggle = page.locator(`${BAR} button[aria-label="${label}"]`);
  await toggle.waitFor();
  const looks: Look[] = [];
  await parkPointer(page);
  looks.push(await steadyLook(page, toggle, false));
  await toggle.hover();
  looks.push(await steadyLook(page, toggle, false));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await parkPointer(page);
  looks.push(await steadyLook(page, toggle, false));
  await toggle.hover();
  looks.push(await steadyLook(page, toggle, false));
  await toggle.click();
  await parkPointer(page);
  return looks;
}

/** The Monaco toggle's look in the same four states. */
async function monacoLooks(page: Page, icon: string): Promise<Look[]> {
  const toggle = page.locator(`.find-widget .monaco-custom-toggle.${icon}`).first();
  await toggle.waitFor();
  const looks: Look[] = [];
  await parkPointer(page);
  looks.push(await steadyLook(page, toggle, true));
  await toggle.hover();
  looks.push(await steadyLook(page, toggle, true));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await parkPointer(page);
  looks.push(await steadyLook(page, toggle, true));
  await toggle.hover();
  looks.push(await steadyLook(page, toggle, true));
  return looks;
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { terminal: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
}

async function openTerminalFind(page: Page): Promise<void> {
  const tabId = await page.evaluate(
    () =>
      window.__visual.store
        .getState()
        .addTab(
          "Visual",
          "local",
          { type: "local", config: {} },
          { contentType: "terminal" }
        ) as string
  );
  await page.waitForFunction(() => window.__VISUAL_INVOKED__?.includes("create_connection"));
  await page.evaluate(
    (id) => window.__visual.store.getState().setTerminalSearchVisible(id, true),
    tabId
  );
  await page.locator(BAR).waitFor();
}

async function openEditorFind(page: Page): Promise<void> {
  await page.evaluate((content) => {
    const store = window.__visual.store.getState() as unknown as {
      openScratchEditorTab(title: string, fileName: string, content: string): void;
    };
    store.openScratchEditorTab("deploy.log", "deploy.log", content);
  }, SAMPLE);
  const editor = page.locator(".monaco-editor").first();
  await editor.waitFor();
  const textarea = editor.locator("textarea").first();
  await textarea.focus();
  // Monaco binds find to Ctrl+F unless it detects a Mac; headless Chromium
  // reports a non-Mac platform, so try Ctrl first and Cmd second.
  const widget = page.locator(".find-widget.visible");
  for (const key of ["Control+f", "Meta+f"]) {
    await textarea.press(key);
    if (
      await widget.waitFor({ timeout: 2000 }).then(
        () => true,
        () => false
      )
    )
      break;
  }
  await widget.waitFor();
  await page.locator(".find-widget textarea, .find-widget input").first().fill("error");
}

const STATES = ["off", "hover", "pressed", "pressed + hover"] as const;

const RUNS: { viewport: { width: number; height: number }; theme: string }[] = [
  ...[
    { width: 800, height: 600 },
    { width: 1280, height: 800 },
  ].flatMap((viewport) => ["dark", "light"].map((theme) => ({ viewport, theme }))),
  { viewport: { width: 1280, height: 800 }, theme: "high-contrast-dark" },
  { viewport: { width: 1280, height: 800 }, theme: "high-contrast-light" },
];

for (const { viewport, theme } of RUNS) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(`editor find toggles at ${size}, ${theme}`, () => {
    test.use({ viewport });

    test("match the terminal find bar's toggles in every state", async ({ page }, testInfo) => {
      await boot(page, theme);
      await openTerminalFind(page);
      const terminal: Look[][] = [];
      for (const { terminal: label } of TOGGLES) terminal.push(await terminalLooks(page, label));
      const bar = join(DIR, `terminal-bar--${size}--${theme}.png`);
      await page.locator(BAR).screenshot({ path: bar, animations: "disabled" });
      await testInfo.attach(`terminal find bar (${size}, ${theme})`, {
        path: bar,
        contentType: "image/png",
      });

      await openEditorFind(page);
      for (const [i, { monaco: icon }] of TOGGLES.entries()) {
        const editor = await monacoLooks(page, icon);
        for (const [s, state] of STATES.entries()) {
          expect.soft(editor[s], `${TOGGLES[i].terminal}, ${state}`).toEqual(terminal[i][s]);
        }
      }
      // All three pressed, pointer parked: the capture to hold beside the bar.
      await parkPointer(page);
      const file = join(DIR, `editor-find--${size}--${theme}.png`);
      await page.locator(".find-widget").first().screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`editor find (${size}, ${theme})`, {
        path: file,
        contentType: "image/png",
      });
    });
  });
}
