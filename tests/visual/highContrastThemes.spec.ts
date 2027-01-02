/**
 * High contrast dark and High contrast light (#6569), checked in the rendered
 * app: the main window, a selected connection row, an open menu with a
 * highlighted item, a focused button and the Appearance settings page, in
 * both themes. Each check reads what the browser resolved (the root marker,
 * the focus ring width, the selected-row bar and outline), and the captures
 * land in screens/high-contrast/ for human review.
 *
 * #6633 adds the places these themes exist for: a terminal with ANSI output in
 * all 16 colours plus bold and dim, a selection and the cursor; the tab strip
 * with an active, an inactive and a keyboard-focused tab; a dialog with a
 * focused field and inline errors; a connect failure screen; an error toast;
 * and the file browser with a selected and a hovered row. Where a check reads
 * colours it also grades them: text at 7:1 (AAA), rings and bars at 3:1
 * (WCAG 1.4.11).
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import { parkPointer } from "./parkPointer";
import { contrastRatio } from "../../app/src/themes/contrast";
import { VISUAL_SESSION_ID } from "./harness/interactionIds";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { highContrastDarkTheme } from "../../app/src/themes/high-contrast-dark";
import { highContrastLightTheme } from "../../app/src/themes/high-contrast-light";

// This spec shows a failure toast on purpose: one shot shows an error toast in each high-contrast theme (#10070).
test.use({ failureToastInShots: true });

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = [highContrastDarkTheme, highContrastLightTheme] as const;
const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";
const DIR = join(SCREENS, "high-contrast");

test.use({ viewport: { width: 1280, height: 800 } });

/** `#rrggbb` as the `rgb(r, g, b)` string getComputedStyle reports. */
function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string, scenario: VisualScenario = {}): Promise<void> {
  // The theme is the saved setting, so Settings ▸ Appearance shows it too.
  await page.addInitScript(
    ([t, s]) => {
      window.__VISUAL_SCENARIO__ = {
        ...s,
        settingsOverrides: { ...s.settingsOverrides, theme: t },
      };
    },
    [theme, scenario] as const
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

/** Resolve any opaque CSS colour (`rgb(...)`, `#rgb`) to `#rrggbb` through a canvas. */
async function toHex(page: Page, color: string): Promise<string> {
  return page.evaluate((c) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.fillStyle = c;
    return ctx.fillStyle;
  }, color);
}

/** WCAG contrast of two CSS colours as the browser resolved them. */
async function contrast(page: Page, fg: string, bg: string): Promise<number> {
  return contrastRatio(await toHex(page, fg), await toHex(page, bg));
}

async function shoot(
  target: { screenshot(o: { path: string; animations: "disabled" }): Promise<unknown> },
  name: string,
  theme: string,
  testInfo: { attach(n: string, o: { path: string; contentType: string }): Promise<void> }
): Promise<void> {
  const file = join(DIR, `${theme}-${name}.png`);
  await target.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(`${name} (${theme})`, { path: file, contentType: "image/png" });
}

const ANSI_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

/**
 * A terminal sample: each of the 16 ANSI colours as foreground and as
 * background, bold and dim, and a prompt for the cursor. It first clears the
 * screen and the scrollback, so a repeated emit leaves one copy.
 */
const ANSI_SAMPLE =
  "\x1b[H\x1b[2J\x1b[3J" +
  [
    "$ ansi-sample",
    "normal  " + ANSI_NAMES.map((n, i) => `\x1b[3${i}m${n}\x1b[0m`).join(" "),
    "bright  " + ANSI_NAMES.map((n, i) => `\x1b[9${i}m${n}\x1b[0m`).join(" "),
    "bg      " + ANSI_NAMES.map((n, i) => `\x1b[4${i}m ${n} \x1b[0m`).join(""),
    "bright  " + ANSI_NAMES.map((n, i) => `\x1b[10${i}m ${n} \x1b[0m`).join(""),
    "bold    \x1b[1mbold text\x1b[0m \x1b[1;31mbold red\x1b[0m \x1b[1;34mbold blue\x1b[0m",
    "dim     \x1b[2mdim text\x1b[0m \x1b[2;31mdim red\x1b[0m \x1b[2;34mdim blue\x1b[0m",
    "error: upstream timed out (selected)",
    "$ ",
  ].join("\r\n");

interface XtermLike {
  options: { theme?: Record<string, string>; minimumContrastRatio?: number };
  buffer: {
    active: {
      length: number;
      getLine(i: number): { translateToString(trim: boolean): string } | undefined;
    };
  };
  select(column: number, row: number, length: number): void;
  focus(): void;
}

/** Open a local terminal tab titled `title` on the visual session. */
async function addTerminalTab(page: Page, title: string): Promise<string> {
  return page.evaluate(
    (t) =>
      window.__visual.store
        .getState()
        .addTab(t, "local", { type: "local", config: {} }, { contentType: "terminal" }) as string,
    title
  );
}

/** Emit the ANSI sample until the terminal of `tabId` shows it. */
async function showAnsiSample(page: Page, tabId: string): Promise<void> {
  const sel = `[data-testid="terminal-renderer-${tabId}"]`;
  const text = () =>
    page.evaluate((s) => {
      const el = document.querySelector(s) as (Element & { _xtermInstance?: XtermLike }) | null;
      const buffer = el?._xtermInstance?.buffer.active;
      if (!buffer) return "";
      return Array.from({ length: buffer.length }, (_, i) =>
        buffer.getLine(i)?.translateToString(true)
      ).join("\n");
    }, sel);
  // The output listener attaches just after `create_connection` resolves, so
  // the first emit can land before it: emit until the text shows.
  await expect
    .poll(
      async () => {
        const shown = await text();
        if (shown.includes("upstream timed out")) return shown;
        await page.evaluate(
          ([session, data]) =>
            window.__visual.emit("terminal-output", { session_id: session, data: btoa(data) }),
          [VISUAL_SESSION_ID, ANSI_SAMPLE] as const
        );
        await page.waitForTimeout(300);
        return text();
      },
      { message: "the terminal to show the ANSI sample", timeout: 15_000 }
    )
    .toContain("upstream timed out");
}

for (const theme of THEMES) {
  test.describe(`${theme.name} (#6569)`, () => {
    test("the main window renders in the theme, marked high-contrast", async ({
      page,
    }, testInfo) => {
      await boot(page, theme.id);
      const contrast = await page.evaluate(() => document.documentElement.dataset.contrast);
      expect(contrast).toBe("high");
      const sidebarBg = await page
        .locator("[data-testid=sidebar]")
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(sidebarBg).toBe(rgb(theme.colors.sidebarBg));
      const file = join(DIR, `${theme.id}-window.png`);
      await page.screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`window (${theme.id})`, { path: file, contentType: "image/png" });
    });

    test("a selected connection row has the wide bar and a full outline", async ({
      page,
    }, testInfo) => {
      await boot(page, theme.id);
      const row = page.locator(".connection-tree__item").first();
      await row.waitFor();
      await row.click();
      await expect(row).toHaveClass(/connection-tree__item--selected/);
      // Hover the next row so the capture shows a hovered row too.
      await page.locator(".connection-tree__item").nth(1).hover();
      await settle(page);
      // The row's wrapper draws its selected ground, so the row button and its
      // actions read as one row (#7915).
      const { bg, shadow } = await row.evaluate((el) => {
        const ground = el.closest(".connection-tree__item-row")!;
        return {
          bg: getComputedStyle(ground).backgroundColor,
          shadow: getComputedStyle(ground).boxShadow,
        };
      });
      expect(bg).toBe(rgb(theme.selection!.bg));
      expect(shadow).toContain(`${rgb(theme.selection!.indicator)} 4px 0px 0px 0px inset`);
      expect(shadow).toContain(`${rgb(theme.selection!.outline!)} 0px 0px 0px 2px inset`);
      const file = join(DIR, `${theme.id}-sidebar.png`);
      await page
        .locator("[data-testid=sidebar]")
        .screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`sidebar (${theme.id})`, { path: file, contentType: "image/png" });
    });

    test("a focused button shows the 3px focus ring", async ({ page }, testInfo) => {
      await boot(page, theme.id);
      const button = page.locator(".terminal-view__toolbar-actions button").first();
      await button.waitFor();
      await button.focus();
      // Keyboard focus, so :focus-visible matches.
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await settle(page);
      const focused = page.locator(":focus-visible");
      const ring = await focused.evaluate((el) => ({
        width: getComputedStyle(el).outlineWidth,
        color: getComputedStyle(el).outlineColor,
      }));
      expect(ring.width).toBe("3px");
      expect(ring.color).toBe(rgb(theme.colors.focusBorder));
      const file = join(DIR, `${theme.id}-toolbar-focus.png`);
      await page
        .locator(".terminal-view__toolbar")
        .screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`toolbar focus (${theme.id})`, {
        path: file,
        contentType: "image/png",
      });
    });

    test("a highlighted menu item is outlined, not only tinted", async ({ page }, testInfo) => {
      await boot(page, theme.id);
      await page.getByRole("button", { name: "More terminal actions" }).click();
      const menu = page.locator(".ui-menu__content").first();
      await menu.waitFor();
      await page.keyboard.press("ArrowDown");
      const item = menu.locator(".ui-menu__item[data-highlighted]").first();
      await item.waitFor();
      await settle(page);
      const outline = await item.evaluate((el) => ({
        width: getComputedStyle(el).outlineWidth,
        style: getComputedStyle(el).outlineStyle,
      }));
      expect(outline.style).toBe("solid");
      expect(outline.width).toBe("3px");
      const file = join(DIR, `${theme.id}-menu.png`);
      await menu.screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`menu (${theme.id})`, { path: file, contentType: "image/png" });
    });

    test("the Appearance page lists the theme with its swatches", async ({ page }, testInfo) => {
      await boot(page, theme.id);
      await page.evaluate(() =>
        window.__visual.store.getState().openSettingsTab({ category: "appearance" })
      );
      await page.locator(SETTINGS_PANEL).waitFor();
      await expect(page.locator(".settings-panel__lazy-fallback")).toHaveCount(0);
      const select = page.locator("[data-testid=appearance-theme-select]");
      await expect(select).toContainText(theme.name);
      // Open the list: every theme shows its swatch strip.
      await select.click();
      const option = page.getByRole("option", { name: theme.name });
      await option.waitFor();
      await expect(option.locator("[data-testid=theme-swatch-strip]")).toHaveCount(1);
      await settle(page);
      const file = join(DIR, `${theme.id}-appearance.png`);
      await page.screenshot({ path: file, animations: "disabled" });
      await testInfo.attach(`appearance (${theme.id})`, { path: file, contentType: "image/png" });
    });
    test("searching high contrast finds the theme, which previews on hover (#7232)", async ({
      page,
    }, testInfo) => {
      await boot(page, theme.id);
      await page.evaluate(() => {
        void window.__visual.store.getState().openSettingsTab();
      });
      await page.locator(SETTINGS_PANEL).waitFor();
      await expect(page.locator(".settings-panel__lazy-fallback")).toHaveCount(0);
      const search = page.locator(`${SETTINGS_PANEL} .settings-search input`);
      for (const query of ["accessibility", "high contrast"]) {
        await search.fill(query);
        await expect(page.locator("[data-testid=settings-result-path-appearance]")).toBeVisible();
        await expect(page.locator("[data-testid=appearance-theme-select]")).toBeVisible();
      }
      await settle(page);
      await shoot(page, "search", theme.id, testInfo);

      // Hovering the option reveals its preview (window chrome, text, terminal).
      await page.locator("[data-testid=appearance-theme-select]").click();
      const option = page.getByRole("option", { name: theme.name });
      await option.waitFor();
      await option.hover();
      const preview = page.locator(`[data-testid=appearance-theme-preview-${theme.id}]`);
      await expect(preview).toBeVisible();
      await settle(page);
      await shoot(page, "preview", theme.id, testInfo);
    });

    test("a terminal shows the 16 ANSI colours, bold, dim, a selection and the cursor (#6633)", async ({
      page,
    }, testInfo) => {
      // Stronger terminal contrast stays off: the theme alone sets the floor (#6636).
      await boot(page, theme.id, {
        terminal: true,
        settingsOverrides: { strongerTerminalContrast: false },
      });
      const tabId = await addTerminalTab(page, "ansi-sample");
      await page.waitForFunction(() => window.__VISUAL_INVOKED__?.includes("create_connection"));
      await showAnsiSample(page, tabId);
      const sel = `[data-testid="terminal-renderer-${tabId}"]`;
      // The terminal draws with the theme's palette, unchanged, and keeps its
      // per-cell minimum contrast for programs that pick unreadable colours.
      const xterm = await page.evaluate((s) => {
        const el = document.querySelector(s) as Element & { _xtermInstance?: XtermLike };
        const term = el._xtermInstance!;
        // Select the error line and focus the terminal so the cursor shows.
        term.select(0, 7, 25);
        term.focus();
        return {
          theme: term.options.theme ?? {},
          minimumContrastRatio: term.options.minimumContrastRatio ?? 1,
        };
      }, sel);
      const c = theme.colors;
      const palette: Record<string, string> = {
        black: c.ansiBlack,
        red: c.ansiRed,
        green: c.ansiGreen,
        yellow: c.ansiYellow,
        blue: c.ansiBlue,
        magenta: c.ansiMagenta,
        cyan: c.ansiCyan,
        white: c.ansiWhite,
        brightBlack: c.ansiBrightBlack,
        brightRed: c.ansiBrightRed,
        brightGreen: c.ansiBrightGreen,
        brightYellow: c.ansiBrightYellow,
        brightBlue: c.ansiBrightBlue,
        brightMagenta: c.ansiBrightMagenta,
        brightCyan: c.ansiBrightCyan,
        brightWhite: c.ansiBrightWhite,
      };
      for (const [key, hex] of Object.entries(palette)) {
        expect(xterm.theme[key]?.toLowerCase(), `xterm ${key}`).toBe(hex.toLowerCase());
      }
      expect(xterm.theme.background?.toLowerCase()).toBe(c.terminalBg.toLowerCase());
      expect(xterm.theme.foreground?.toLowerCase()).toBe(c.terminalFg.toLowerCase());
      // A high-contrast theme implies the 7:1 per-cell floor even with Settings ▸
      // Accessibility ▸ Stronger terminal contrast off (#6636).
      expect(xterm.minimumContrastRatio, "xterm minimumContrastRatio").toBe(7);
      // Text and cursor as the terminal draws them, on its background.
      expect(
        contrastRatio(xterm.theme.foreground!, xterm.theme.background!)
      ).toBeGreaterThanOrEqual(7);
      expect(
        contrastRatio(xterm.theme.cursor!, xterm.theme.background!),
        "cursor on the terminal background"
      ).toBeGreaterThanOrEqual(3);
      await settle(page);
      await page.waitForTimeout(200);
      await shoot(page.locator(sel), "terminal-ansi", theme.id, testInfo);
    });

    test("the tab strip tells the active, an inactive and the focused tab apart (#6633)", async ({
      page,
    }, testInfo) => {
      await boot(page, theme.id, { terminal: true });
      await addTerminalTab(page, "build-server");
      await addTerminalTab(page, "prod-db");
      await addTerminalTab(page, "staging-web");
      const bar = page.locator("[data-testid=tab-bar]");
      const tabs = bar.locator("[role=tab]");
      await expect(tabs).toHaveCount(3);
      const active = bar.locator(".tab--active");
      await expect(active).toContainText("staging-web");
      // Keyboard focus moves to the first tab while the last stays active.
      await active.focus();
      await page.keyboard.press("Home");
      const focused = bar.locator("[role=tab]:focus-visible");
      await expect(focused).toContainText("build-server");
      await settle(page);

      const read = await page.evaluate(() => {
        const barEl = document.querySelector("[data-testid=tab-bar]")!;
        const act = barEl.querySelector(".tab--active")!;
        const inactive = Array.from(barEl.querySelectorAll("[role=tab]")).find(
          (t) => !t.classList.contains("tab--active")
        )!;
        const s = (el: Element) => getComputedStyle(el);
        return {
          barBg: s(barEl).backgroundColor,
          activeFg: s(act).color,
          activeBg: s(act).backgroundColor,
          activeTop: s(act).borderTopColor,
          inactiveFg: s(inactive).color,
          inactiveBg: s(inactive).backgroundColor,
        };
      });
      // The focused tab draws an inset outline (#6640): 3px in high contrast,
      // pulled inside the tab by a negative offset, so the strip never clips it.
      const ring = await focused.evaluate((el) => {
        const s = getComputedStyle(el);
        const tab = el.getBoundingClientRect();
        const strip = el.closest("[data-testid=tab-bar]")!.getBoundingClientRect();
        return {
          style: s.outlineStyle,
          width: s.outlineWidth,
          color: s.outlineColor,
          offset: s.outlineOffset,
          shadow: s.boxShadow,
          inside:
            tab.left >= strip.left &&
            tab.right <= strip.right &&
            tab.top >= strip.top &&
            tab.bottom <= strip.bottom,
        };
      });
      expect(ring.style, "focus ring style").toBe("solid");
      expect(ring.width, "focus ring width").toBe("3px");
      expect(ring.color, "focus ring colour").toBe(rgb(theme.colors.focusBorder));
      expect(ring.offset, "focus ring offset").toBe("-3px");
      expect(ring.shadow, "focus ring box-shadow").toBe("none");
      expect(ring.inside, "focus ring inside the strip").toBe(true);
      expect(
        await contrast(page, read.activeFg, read.activeBg),
        "active tab title"
      ).toBeGreaterThanOrEqual(7);
      expect(
        await contrast(
          page,
          read.inactiveFg,
          read.inactiveBg === "rgba(0, 0, 0, 0)" ? read.barBg : read.inactiveBg
        ),
        "inactive tab title"
      ).toBeGreaterThanOrEqual(7);
      expect(
        await contrast(page, read.activeTop, read.barBg),
        "active tab's top bar on the strip"
      ).toBeGreaterThanOrEqual(3);
      expect(
        await contrast(page, rgb(theme.colors.focusBorder), read.barBg),
        "focus ring on the strip"
      ).toBeGreaterThanOrEqual(3);
      await shoot(bar, "tab-strip", theme.id, testInfo);
    });

    test("a dialog shows a focused field and its inline errors (#6633)", async ({
      page,
    }, testInfo) => {
      await boot(page, theme.id, { populated: true });
      await page.evaluate(() => {
        const state = window.__visual.store.getState() as unknown as {
          sidebarView: string;
          setSidebarView(view: string): void;
          loadAutomations(): Promise<void>;
        };
        if (state.sidebarView !== "automations") state.setSidebarView("automations");
        return state.loadAutomations();
      });
      // New ▾ ▸ Automation…, then a Type keys step (#8297).
      await page.locator("[data-testid=automation-new-btn]").click();
      await page.locator("[data-testid=automation-new-automation]").click();
      const dialog = page.locator("[data-testid=automation-editor-dialog]");
      await dialog.waitFor();
      await page.locator("[data-testid=automation-editor-add-step]").click();
      await page.locator("[data-testid=automation-editor-add-step-type-keys]").click();
      // The menu has closed once the new step's keys field has the focus: its
      // close moves the focus there. Clicking Save before that is a race: the
      // forced click lands while the menu still holds the pointer, or Save
      // focuses Name and the menu's close then takes the focus back.
      await expect(page.locator("[data-testid=automation-editor-keys-text-0-0]")).toBeFocused();
      await expect(page.getByRole("menu")).toHaveCount(0);
      // Save lists every reason and focuses the first invalid field.
      await page.locator("[data-testid=automation-editor-save-run]").click({ force: true });
      const error = page.locator("[data-testid=automation-editor-keys-error-0-0]");
      await expect(error).toBeVisible();
      const name = page.locator("[data-testid=automation-editor-name]");
      await expect(name).toBeFocused();
      await settle(page);

      const field = await name.evaluate((el) => ({
        shadow: getComputedStyle(el).boxShadow,
        border: getComputedStyle(el).borderTopColor,
      }));
      // A focused field in error shows one ring, in the error colour (#6732):
      // the same 5px high-contrast ring, never a red border inside a focus ring.
      expect(field.shadow).toContain(`${rgb(theme.colors.colorError)} 0px 0px 0px 5px`);
      expect(field.shadow).not.toContain(rgb(theme.colors.focusBorder));
      expect(field.border).toBe(rgb(theme.colors.colorError));
      const errorColors = await error.evaluate((el) => {
        let bg = "rgb(255, 255, 255)";
        for (let n: Element | null = el; n; n = n.parentElement) {
          const b = getComputedStyle(n).backgroundColor;
          if (b !== "rgba(0, 0, 0, 0)" && b !== "transparent") {
            bg = b;
            break;
          }
        }
        return { fg: getComputedStyle(el).color, bg };
      });
      expect(
        await contrast(page, errorColors.fg, errorColors.bg),
        "inline error text"
      ).toBeGreaterThanOrEqual(7);
      expect(
        await contrast(page, rgb(theme.colors.colorError), errorColors.bg),
        "error focus ring on the dialog"
      ).toBeGreaterThanOrEqual(3);
      await shoot(dialog, "dialog-errors", theme.id, testInfo);
    });

    test("a connect failure screen and an error toast (#6633)", async ({ page }, testInfo) => {
      await boot(page, theme.id, { connectOverlay: true });
      await page.evaluate(() => {
        window.__VISUAL_HOLD_CONNECT__ = false;
      });
      const overlay =
        "[data-testid=terminal-connection-overlay]:not(.terminal-connection-overlay--hidden)";
      await page.evaluate(
        () =>
          window.__visual.store
            .getState()
            .addTab(
              "fail.example",
              "ssh",
              { type: "ssh", config: { host: "fail.example", port: 22, username: "admin" } },
              { contentType: "terminal", connectionId: "saved-failed" }
            ) as string
      );
      const heading = page.locator(`${overlay} .ui-content-overlay__heading`);
      await expect(heading).toHaveText("Connection failed");
      await expect
        .poll(() =>
          page
            .locator(`${overlay} .ui-content-overlay`)
            .evaluate((el) =>
              el.getAnimations().every((a) => a.playState === "finished" || a.playState === "idle")
                ? Number(getComputedStyle(el).opacity)
                : -1
            )
        )
        .toBe(1);
      // The overlay's surface is the terminal background at 88% over the
      // terminal itself, so the heading reads against the terminal background.
      const headingFg = await heading.evaluate((el) => getComputedStyle(el).color);
      expect(
        await contrast(page, headingFg, rgb(theme.colors.terminalBg)),
        "failure heading"
      ).toBeGreaterThanOrEqual(7);
      await settle(page);
      await shoot(page.locator(overlay), "connect-failed", theme.id, testInfo);

      await page.evaluate(async () => {
        const { toast } = await import("/app/src/components/ui/Toast/toast.ts");
        toast.error("Connection failed", {
          description: "fail.example: Permission denied (publickey,password).",
        });
      });
      const toast = page.locator("[data-sonner-toast]").first();
      await expect(toast).toBeVisible();
      await parkPointer(page);
      await page.waitForTimeout(500);
      const toastColors = await toast.evaluate((el) => {
        const s = (q: string) => el.querySelector(q)!;
        return {
          bg: getComputedStyle(el).backgroundColor,
          title: getComputedStyle(s("[data-title]")).color,
          description: getComputedStyle(s("[data-description]")).color,
          close: getComputedStyle(s("[data-close-button]")).color,
        };
      });
      expect(
        await contrast(page, toastColors.title, toastColors.bg),
        "toast title"
      ).toBeGreaterThanOrEqual(7);
      expect(
        await contrast(page, toastColors.description, toastColors.bg),
        "toast description"
      ).toBeGreaterThanOrEqual(7);
      expect(
        await contrast(page, toastColors.close, toastColors.bg),
        "toast close"
      ).toBeGreaterThanOrEqual(3);
      await shoot(toast, "toast-error", theme.id, testInfo);
    });

    test("the file browser shows a selected and a hovered row (#6633)", async ({
      page,
    }, testInfo) => {
      await boot(page, theme.id, { terminal: true, fileListing: true });
      await addTerminalTab(page, "Shell");
      await page.evaluate(() => {
        const state = window.__visual.store.getState() as unknown as {
          sidebarView: string;
          sidebarCollapsed: boolean;
          setSidebarView(view: string): void;
        };
        if (state.sidebarView !== "files" || state.sidebarCollapsed) state.setSidebarView("files");
      });
      const notes = page.locator("[data-testid='file-row-notes.md']");
      await notes.waitFor();
      await notes.click();
      const selected = page.locator(".file-browser__row-wrapper.ui-row--selected");
      await expect(selected).toHaveCount(1);
      await page.locator("[data-testid='file-row-report.pdf']").hover();
      await settle(page);
      await page.waitForTimeout(200);
      const row = await selected.evaluate((el) => ({
        bg: getComputedStyle(el).backgroundColor,
        shadow: getComputedStyle(el).boxShadow,
        fg: getComputedStyle(el.querySelector("[data-testid^=file-row-]") ?? el).color,
      }));
      expect(row.bg).toBe(rgb(theme.selection!.bg));
      expect(row.shadow).toContain(`${rgb(theme.selection!.indicator)} 4px 0px 0px 0px inset`);
      expect(await contrast(page, row.fg, row.bg), "selected row text").toBeGreaterThanOrEqual(7);
      expect(
        await contrast(page, rgb(theme.selection!.outline!), row.bg),
        "selected row outline"
      ).toBeGreaterThanOrEqual(3);
      await shoot(page.locator("[data-testid=sidebar]"), "file-browser", theme.id, testInfo);
    });
  });
}
