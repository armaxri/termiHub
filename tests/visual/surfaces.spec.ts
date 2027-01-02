/**
 * Rendered visual checks (#4712).
 *
 * Boots the real frontend against the in-browser IPC mock at three window sizes
 * and audits the surfaces user testing found broken (#4708–#4711): every
 * Settings category on a fresh start, every sidebar at its default and minimum
 * width, and the main dialogs. The assertions need no baseline images (see
 * layoutAudit.ts); every surface is also screenshotted for human review.
 *
 * These surfaces replaced guided-manual release checks (#4928): MT-CRED-17
 * (unlock and password dialog spacing), MT-UI-54 (Settings rows styled on a
 * fresh start, also at a narrow Settings tab), MT-UI-55 (Settings section
 * headers at the minimum window and on one row when wide) and the look of
 * MT-UI-56 (imported workspace confirmations at every window size); and since
 * #4954 MT-UI-53 (sidebar rows at the default and minimum width: cut names keep
 * a tooltip, row actions show on hover and focus, overflow items act like
 * their buttons). The layout rules they assert live in expectations.ts.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "./visualTest";

import { t } from "../../app/src/i18n/catalog";
import { allowedBy, ALLOWLIST, type AllowEntry } from "./allowlist";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { STORED_SECRET_CONNECTIONS } from "./harness/storedSecretIds";
import { EDITOR_PICKER_CONNECTIONS } from "./harness/editorPickers";
import { INSTALLED_PLUGIN_IDS, INSTALLED_PLUGINS } from "./harness/installedPlugins";
import {
  cutNames,
  oneRowHeaderIssues,
  rowActionIssues,
  settingsFieldIssues,
  stackedGapIssues,
} from "./expectations";
import { auditLayout, type LayoutIssue } from "./layoutAudit";
import { middleEllipsisProblems } from "./middleEllipsisAudit";
import {
  EMPTY_STATE_WINDOWS,
  SCREENS,
  SIDEBAR_ROWS,
  SIDEBAR_WIDTHS,
  SIDEBARS,
  STORE_DIALOGS,
  THEMES,
  USAGE_DIR,
  WINDOWS,
  type SidebarRowKind,
} from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";
import { clickToolbarAction } from "./toolbarAction";
import { parkPointer } from "./parkPointer";

const STYLED_CLASSES = styledPrimitiveClasses();

declare global {
  interface Window {
    /** What the harness exposes (see harness/boot.ts). */
    __visual: VisualHandle;
  }
}

/**
 * Audits the surfaces of one test. Each surface is its own soft assertion, so
 * one broken surface (or a later timeout) never hides the others' results.
 */
class SurfaceReport {
  private readonly consoleErrors: string[] = [];
  private readonly used = new Set<AllowEntry>();

  constructor(
    private readonly page: Page,
    private readonly testInfo: TestInfo,
    private readonly windowName: string
  ) {
    page.on("console", (msg) => {
      if (msg.type() === "error") this.consoleErrors.push(msg.text().split("\n")[0]);
    });
    page.on("pageerror", (err) => this.consoleErrors.push(`uncaught: ${err.message}`));
  }

  /** Audit one surface, screenshot it, and soft-fail on anything not allowlisted. */
  async check(surface: string, root: string, extra: LayoutIssue[] = []): Promise<void> {
    await settle(this.page);
    const found = await this.page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
    const consoleIssues = this.consoleErrors
      .splice(0)
      .map((text): LayoutIssue => ({ kind: "console-error", where: "console", detail: text }));
    const unexpected: string[] = [];
    for (const issue of [...found, ...extra, ...consoleIssues]) {
      const entry = allowedBy(surface, issue);
      if (entry) this.used.add(entry);
      else unexpected.push(`[${issue.kind}] ${issue.where} — ${issue.detail}`);
    }
    const file = join(SCREENS, this.windowName, `${surface.replace(/[/@]/g, "_")}.png`);
    await this.page.screenshot({ path: file });
    await this.testInfo.attach(surface, { path: file, contentType: "image/png" });
    expect
      .soft(unexpected, `${surface} @ ${this.windowName}:\n  ${unexpected.join("\n  ")}`)
      .toEqual([]);
  }

  /**
   * Record which allowlist entries this test used (globalTeardown warns about
   * entries no test used) and note IPC commands the mock left unanswered.
   */
  async finish(): Promise<void> {
    mkdirSync(USAGE_DIR, { recursive: true });
    writeFileSync(
      join(USAGE_DIR, `${this.testInfo.testId}.json`),
      JSON.stringify([...this.used].map((entry) => ALLOWLIST.indexOf(entry)))
    );
    const unhandled = await this.page.evaluate(() => [...new Set(window.__VISUAL_UNHANDLED__)]);
    if (unhandled.length > 0) {
      this.testInfo.annotations.push({
        type: "info",
        description: `IPC commands answered with the null fallback: ${unhandled.join(", ")}`,
      });
    }
  }
}

/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const VISIBLE_EDITOR = '.connection-editor:not([style*="display: none"])';

/** Wait for React to commit and the browser to lay out the change. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await page.waitForTimeout(200);
}

/** Load the harness with a scenario and wait until the app shell is up. */
async function boot(page: Page, scenario: VisualScenario = {}): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await settle(page);
}

/** The open Settings category panel. */
const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";

/** The window wide enough for a Settings section header to fit on one row. */
const WIDEST = WINDOWS[0].name;

/** Open a Settings category and wait until its lazy chunk has rendered. */
async function openSettings(page: Page, category: string): Promise<void> {
  await store(page, "openSettingsTab", { category });
  await page.locator(SETTINGS_PANEL).waitFor();
  await expect(page.locator(".settings-panel__lazy-fallback")).toHaveCount(0);
}

/** Call an app-store action by name (the harness exposes the store). */
async function store(page: Page, action: string, ...args: unknown[]): Promise<void> {
  await page.evaluate(
    ([name, rest]) => {
      void window.__visual.store.getState()[name as string](...(rest as unknown[]));
    },
    [action, args] as const
  );
}

/** Show a sidebar view. `setSidebarView` on the current view would collapse it. */
async function showSidebar(page: Page, view: string): Promise<void> {
  await page.evaluate((v) => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== v || state.sidebarCollapsed) state.setSidebarView(v);
  }, view);
  await page.locator("[data-testid=sidebar]").waitFor();
}

/** The minimum sidebar width the resize handle allows. */
async function sidebarMinWidth(page: Page): Promise<number> {
  const min = Number(
    await page.locator("[data-testid=sidebar-resize-handle]").getAttribute("aria-valuemin")
  );
  expect(min, "sidebar resize handle exposes its minimum").toBeGreaterThan(0);
  return min;
}

/** Move the pointer off the sidebar, drop keyboard focus, and wait for tooltips to close. */
async function rest(page: Page): Promise<void> {
  await parkPointer(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(page.locator("[role=tooltip]")).toHaveCount(0);
}

/**
 * MT-UI-53 (#4954): every cut name of one row kind exposes its full text — as
 * a native `title`, or as the tooltip that hovering the start of the name opens.
 */
async function cutNameIssues(
  page: Page,
  kind: SidebarRowKind,
  requireCut: boolean
): Promise<LayoutIssue[]> {
  const rows = `[data-testid=sidebar] ${kind.row}`;
  const cut = await page.evaluate(cutNames, { rows, name: kind.name });
  const issues: LayoutIssue[] = [];
  const hidden = cut.filter((c) => c.cut);
  // A two-line name is cut only on its second line (#6469).
  const oneLine = hidden.filter((c) => !c.folded);
  if (kind.twoLines && oneLine.length > 0) {
    issues.push({
      kind: "expectation",
      where: `${kind.kind} rows`,
      detail: `${oneLine.length} names are cut on one line; they take two first`,
    });
  }
  // #6439: every row kind proves its full-text tooltip on a name that is cut
  // or on two lines.
  if (requireCut && cut.length === 0) {
    issues.push({
      kind: "expectation",
      where: `${kind.kind} rows`,
      detail: "no name is cut or wrapped at this width, so the tooltip check saw nothing",
    });
  }
  for (const { index, text } of cut.filter((c) => !c.titled)) {
    const where = `${kind.kind} row "${text.slice(0, 40)}"`;
    const name = page.locator(rows).nth(index).locator(kind.name).first();
    // Hover the start of the name: on hover the row's actions overlay its end.
    // In view first: a hover that scrolls it there would leave `box` stale, and
    // the move below would land on whatever took its place (#6431).
    await name.scrollIntoViewIfNeeded();
    const box = await name.boundingBox();
    const y = (box?.height ?? 16) / 2;
    const reached = await name
      .hover({ position: { x: 4, y }, timeout: 2000 })
      .then(() => true)
      .catch(() => false);
    if (!reached || !box) {
      issues.push({
        kind: "expectation",
        where,
        detail: "the start of the cut name cannot be hovered (covered on hover)",
      });
      await rest(page);
      continue;
    }
    // The first pointer contact arms TruncatedText; Radix opens on the next move.
    await page.mouse.move(box.x + 8, box.y + y);
    const shown = await page
      .locator("[role=tooltip]")
      .filter({ hasText: text })
      .first()
      .waitFor({ state: "attached", timeout: 2000 })
      .then(() => true)
      .catch(() => false);
    if (!shown) {
      issues.push({
        kind: "expectation",
        where,
        detail: "the name is cut but neither a title nor a hover tooltip shows the full text",
      });
    }
    await rest(page);
  }
  return issues;
}

/**
 * MT-UI-53 (#4954): hovering a row, and keyboard focus on it, shows its actions
 * unclipped. Checks every row of the kind (each state has its own action set).
 */
async function rowRevealIssues(page: Page, kind: SidebarRowKind): Promise<LayoutIssue[]> {
  const rows = page.locator(`[data-testid=sidebar] ${kind.row}`);
  const count = await rows.count();
  if (count === 0) {
    return [{ kind: "expectation", where: `${kind.kind} rows`, detail: "no row rendered" }];
  }
  const issues: LayoutIssue[] = [];
  const args = { row: "[data-visual-row]", actions: kind.actions };
  for (let i = 0; i < count; i++) {
    const row = rows.nth(i);
    await row.evaluate((el) => {
      for (const n of document.querySelectorAll("[data-visual-row]")) {
        n.removeAttribute("data-visual-row");
      }
      el.setAttribute("data-visual-row", "");
    });
    await row.hover({ position: { x: 4, y: 4 } });
    await settle(page);
    issues.push(...(await page.evaluate(rowActionIssues, { ...args, via: "hover" })));
    await rest(page);
    // Keyboard focus: the row itself when it is in the tab order (roving
    // tabindex), else its first focusable part.
    await row.evaluate((el) => {
      const target = el.matches("[tabindex]")
        ? el
        : el.querySelector<HTMLElement>("[tabindex], button, a[href]");
      (target as HTMLElement | null)?.focus();
    });
    await settle(page);
    issues.push(...(await page.evaluate(rowActionIssues, { ...args, via: "focus" })));
    await rest(page);
  }
  return issues;
}

/**
 * #6719: with the field empty, the disabled Unlock must not look like the
 * secondary Cancel beside it, and "Forgot master password?" must read as a
 * link (no box, underlined). Runs in the page, so it sees resolved colours.
 */
function unlockActionLookIssues(): LayoutIssue[] {
  const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid=${id}]`);
  const unlock = byId("unlock-dialog-unlock");
  const cancel = byId("unlock-dialog-cancel");
  const forgot = byId("unlock-dialog-forgot");
  if (!unlock || !cancel || !forgot) {
    return [{ kind: "expectation", where: "unlock dialog", detail: "an action is missing" }];
  }
  const issues: LayoutIssue[] = [];
  const unlockBg = getComputedStyle(unlock).backgroundColor;
  // Off with a reason (#9319): aria-disabled, so it stays focusable.
  if (unlock.getAttribute("aria-disabled") !== "true") {
    issues.push({ kind: "expectation", where: "unlock", detail: "Unlock enabled on empty field" });
  } else if (unlockBg === getComputedStyle(cancel).backgroundColor) {
    issues.push({
      kind: "expectation",
      where: "unlock",
      detail: `disabled Unlock shares Cancel's fill ${unlockBg}`,
    });
  }
  const link = getComputedStyle(forgot);
  if (!link.textDecorationLine.includes("underline")) {
    issues.push({ kind: "expectation", where: "forgot", detail: "reset action is not underlined" });
  }
  if (link.backgroundColor !== "rgba(0, 0, 0, 0)" && link.backgroundColor !== "transparent") {
    issues.push({
      kind: "expectation",
      where: "forgot",
      detail: `reset action has a box fill ${link.backgroundColor}`,
    });
  }
  return issues;
}

for (const win of WINDOWS) {
  test.describe(`window ${win.name}`, () => {
    test.use({ viewport: { width: win.width, height: win.height } });

    test("settings categories render styled on a fresh start", async ({ page }, testInfo) => {
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page);
      // Fresh start: Settings is the first thing opened — no connection editor
      // (and so none of its lazily loaded CSS) has been loaded yet (#4708).
      // The categories come from the rendered nav, so a new one is covered as
      // soon as it exists.
      await store(page, "openSettingsTab");
      const nav = page.locator(".settings-nav [data-testid^=settings-nav-]");
      await nav.first().waitFor();
      const categories = (
        await nav.evaluateAll((items) =>
          items.map((item) => item.getAttribute("data-testid") ?? "")
        )
      ).map((testId) => testId.replace("settings-nav-", ""));
      expect(categories.length, "settings nav lists its categories").toBeGreaterThan(10);
      for (const category of categories) {
        await openSettings(page, category);
        // MT-UI-54: rows keep their label/control/hint layout; MT-UI-55: when
        // the window is wide, each section header keeps title and buttons on one row.
        const extra = await page.evaluate(settingsFieldIssues, SETTINGS_PANEL);
        if (win.name === WIDEST)
          extra.push(...(await page.evaluate(oneRowHeaderIssues, SETTINGS_PANEL)));
        await report.check(`settings/${category}`, SETTINGS_PANEL, extra);
      }
      await report.finish();
    });

    test("trusted hosts with imported workspace confirmations", async ({ page }, testInfo) => {
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, { importConfirmations: true });
      await store(page, "openSettingsTab", { category: "trusted-hosts" });
      const section = page.locator("[data-testid=imported-confirmations]");
      await section.scrollIntoViewIfNeeded();
      // Wait until the keys are matched against the saved workspace (#4445).
      await page.locator("[data-testid=imported-confirmations-group-ws-test]").waitFor();
      await page.locator("[data-testid=imported-confirmations-group-unused]").waitFor();
      await section.scrollIntoViewIfNeeded();
      await report.check(
        "settings/trusted-hosts-imported-confirmations",
        ".settings-panel:not(.settings-panel--hidden)"
      );
      await page.locator("[data-testid=imported-confirmations-revoke-all]").click();
      // A danger confirm is an alert dialog (#6155).
      await page.getByRole("alertdialog").waitFor();
      await report.check("dialog/revoke-imported-confirmations", "[role=alertdialog]");
      await report.finish();
    });

    test("sidebars fit at default and minimum width", async ({ page }, testInfo) => {
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page);
      const minWidth = await sidebarMinWidth(page);
      for (const view of SIDEBARS) {
        await showSidebar(page, view);
        for (const width of SIDEBAR_WIDTHS) {
          await store(
            page,
            "setSidebarWidth",
            width.width === "aria-valuemin" ? minWidth : width.width
          );
          await report.check(`sidebar/${view}@${width.name}`, "[data-testid=sidebar]");
          // A collapsed toolbar shows its primary action plus one "…" menu
          // (#4824): open the first one so the screenshot shows what it holds.
          const overflow = page.locator("[data-testid=sidebar] .ui-toolbar__overflow").first();
          if (width.width === "aria-valuemin" && (await overflow.isVisible())) {
            await overflow.click();
            await page.getByRole("menu").waitFor();
            await report.check(`sidebar/${view}@${width.name}-overflow-menu`, "[role=menu]");
            await page.keyboard.press("Escape");
            await expect(page.getByRole("menu")).toHaveCount(0);
            // Leave no hover/focus ring on the trigger for the next screenshot.
            await parkPointer(page);
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          }
        }
      }
      await report.finish();
    });

    test("sidebar rows keep cut names readable and show actions on hover and focus", async ({
      page,
    }, testInfo) => {
      // MT-UI-53 (#4954): on every seeded row kind, at the default and the
      // minimum sidebar width.
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page);
      const minWidth = await sidebarMinWidth(page);
      for (const kind of SIDEBAR_ROWS) {
        await showSidebar(page, kind.view);
        for (const width of SIDEBAR_WIDTHS) {
          const min = width.width === "aria-valuemin";
          await store(page, "setSidebarWidth", min ? minWidth : width.width);
          await settle(page);
          await rest(page);
          const cutIssues = await cutNameIssues(page, kind, min);
          const revealIssues = await rowRevealIssues(page, kind);
          // A cut name follows its row's room a frame later (#6413).
          await settle(page);
          const extra = [
            ...cutIssues,
            ...revealIssues,
            // #6413: a cut name loses its middle, never its end.
            ...(await page.evaluate(middleEllipsisProblems)).map(
              (detail): LayoutIssue => ({ kind: "expectation", where: `${kind.kind} rows`, detail })
            ),
          ];
          await report.check(`rows/${kind.kind}@${width.name}`, "[data-testid=sidebar]", extra);
        }
      }
      await report.finish();
    });

    test("unlock dialog", async ({ page }, testInfo) => {
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, { credentialStore: { mode: "master_password", status: "locked" } });
      await store(page, "setUnlockDialogOpen", true);
      await page.getByRole("dialog").waitFor();
      // MT-CRED-17: description, field, error and reset link are separate lines
      // with a clear gap; the audit's text-overlap check covers the focus ring.
      const order = {
        testIds: [
          "unlock-dialog-description",
          "unlock-dialog-input",
          "unlock-dialog-error",
          "unlock-dialog-forgot",
        ],
        minGap: 4,
      };
      const input = page.locator("[data-testid=unlock-dialog-input]");
      await input.focus();
      await report.check("dialog/unlock", "[role=dialog]", [
        ...(await page.evaluate(stackedGapIssues, order)),
        ...(await page.evaluate(unlockActionLookIssues)),
      ]);
      // A wrong password (the mock rejects every unlock) adds the error line.
      await input.fill("not-the-master-password");
      await page.locator("[data-testid=unlock-dialog-unlock]").click();
      const error = page.locator("[data-testid=unlock-dialog-error]");
      await error.waitFor();
      // The mock rejects with the backend's typed unlock error (#9322), so the
      // line reads the app's own wording, never a raw backend string.
      await expect(error).toHaveText(t("savedPasswords.wrongMasterPassword"));
      await input.focus();
      await report.check(
        "dialog/unlock-wrong-password",
        "[role=dialog]",
        await page.evaluate(stackedGapIssues, order)
      );
      await report.finish();
    });

    test("keyboard shortcuts overlay", async ({ page }, testInfo) => {
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page);
      await store(page, "setShortcutsOverlayOpen", true);
      await page.getByRole("dialog").waitFor();
      // The platform is known locally, so the overlay lists ONE shortcut column
      // (#4711): an "Action" column plus the running platform's bindings.
      const headers = await page.getByRole("dialog").locator("thead th").allInnerTexts();
      const extra: LayoutIssue[] =
        headers.length === 2
          ? []
          : [
              {
                kind: "expectation",
                where: "shortcuts table header",
                detail: `expected Action + one shortcut column, got [${headers.join(", ")}]`,
              },
            ];
      await report.check("dialog/shortcuts", "[role=dialog]", extra);
      await report.finish();
    });

    test("connection editor with stored secrets", async ({ page }, testInfo) => {
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, {
        storedSecrets: true,
        credentialStore: { mode: "master_password", status: "unlocked" },
      });
      // A plugin connection with two stored schema secrets: one kept ("saved"
      // placeholder + Clear), one marked for removal ("removed on save" + Undo).
      await store(page, "openConnectionEditorTab", STORED_SECRET_CONNECTIONS.plugin);
      const editor = page.locator(VISIBLE_EDITOR);
      await editor.locator("[data-testid=field-apiToken-secret-saved]").waitFor();
      await editor.locator("[data-testid=field-signingSecret-secret-clear]").click();
      await editor.locator("[data-testid=field-signingSecret-secret-cleared]").waitFor();
      await report.check("editor/stored-field-secret", VISIBLE_EDITOR);

      // An SSH connection whose inline jump-host hop password is stored.
      await store(page, "openConnectionEditorTab", STORED_SECRET_CONNECTIONS.hop);
      const hopSecret = page.locator(
        `${VISIBLE_EDITOR} [data-testid=jump-host-password-0-secret-saved]`
      );
      await hopSecret.waitFor();
      await hopSecret.scrollIntoViewIfNeeded();
      // Scrolled to the hop's password, the field still says whose it is: a
      // lone hop sits in a titled card and its labels name it (#6477).
      await expect(
        page.locator(`${VISIBLE_EDITOR} [data-testid=jump-host-card-title-0]`)
      ).toHaveText("Jump host");
      await expect(
        page.locator(`${VISIBLE_EDITOR} [data-testid=jump-host-password-0-label]`)
      ).toContainText("Jump host password");
      await report.check("editor/stored-hop-secret", VISIBLE_EDITOR);

      // The connection's own saved password (#6965): the same row, with Clear,
      // learned from key names only — then cleared, with Undo.
      await store(page, "openConnectionEditorTab", STORED_SECRET_CONNECTIONS.password);
      const savedPassword = page.locator(
        `${VISIBLE_EDITOR} [data-testid=field-password-secret-saved]`
      );
      await savedPassword.waitFor();
      await expect(savedPassword).toHaveText("Password saved");
      await report.check("editor/saved-password", VISIBLE_EDITOR);
      await page.locator(`${VISIBLE_EDITOR} [data-testid=field-password-secret-clear]`).click();
      await expect(
        page.locator(`${VISIBLE_EDITOR} [data-testid=field-password-secret-cleared]`)
      ).toHaveText("Saved password will be removed on save");
      await report.check("editor/saved-password-cleared", VISIBLE_EDITOR);

      // A saved key passphrase shows under the key path (#6965).
      await store(page, "openConnectionEditorTab", STORED_SECRET_CONNECTIONS.passphrase);
      const savedPassphrase = page.locator(
        `${VISIBLE_EDITOR} [data-testid=field-keyPath-secret-saved]`
      );
      await savedPassphrase.waitFor();
      await savedPassphrase.scrollIntoViewIfNeeded();
      await expect(savedPassphrase).toHaveText("Key passphrase saved");
      await report.check("editor/saved-passphrase", VISIBLE_EDITOR);
      await report.finish();
    });

    test("connection editor key and credential pickers", async ({ page }, testInfo) => {
      // #6513: the SSH key picker lists the private keys in ~/.ssh, a picked
      // key validates, and the shared-credential source picker offers only
      // credentials of the kind the auth method needs.
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, {
        editorPickers: true,
        credentialStore: { mode: "master_password", status: "unlocked" },
      });
      await store(page, "openConnectionEditorTab", EDITOR_PICKER_CONNECTIONS.key);
      const editor = page.locator(VISIBLE_EDITOR);
      const keyInput = editor.locator("[data-testid$=key-path-input]");
      await keyInput.waitFor();
      await keyInput.scrollIntoViewIfNeeded();
      await keyInput.focus();
      const options = editor.locator("[data-testid$=key-path-dropdown] [role=option]");
      // Public keys, known_hosts and config are not offered.
      await expect(options).toHaveText([
        /^id_ed25519/,
        /^id_rsa_legacy-build-server-2019/,
        /^work_github_ed25519/,
      ]);
      // The open list paints over the fields below it (the audit has no notion
      // of an opaque popup), so it audits the list; "picked" audits the editor.
      await report.check(
        "editor/key-picker-open",
        `${VISIBLE_EDITOR} [data-testid$=key-path-dropdown]`
      );
      await options.first().dispatchEvent("mousedown");
      await expect(editor.locator("[data-testid$=key-path-validation]")).toHaveText(
        "Valid OpenSSH private key."
      );
      await report.check("editor/key-picker-picked", VISIBLE_EDITOR);

      const source = editor.locator("[data-testid=named-credential-select]");
      await source.scrollIntoViewIfNeeded();
      await source.click();
      const listbox = page.locator("[data-testid=named-credential-select-listbox]");
      await expect(listbox.getByRole("option")).toHaveText([
        "This connection's passphrase",
        "Deploy key passphrase",
        "New shared credential…",
      ]);
      await report.check("editor/passphrase-source-open", VISIBLE_EDITOR);
      await page.keyboard.press("Escape");
      await expect(listbox).toHaveCount(0);

      // A password connection whose shared credential was deleted.
      await store(page, "openConnectionEditorTab", EDITOR_PICKER_CONNECTIONS.missing);
      const missing = page.locator(`${VISIBLE_EDITOR} [data-testid=named-credential-picker]`);
      await missing.waitFor();
      await missing.scrollIntoViewIfNeeded();
      await expect(missing).toContainText("no longer exists");
      await report.check("editor/password-source-missing", VISIBLE_EDITOR);
      await missing.locator("[data-testid=named-credential-select]").click();
      await expect(listbox.getByRole("option")).toHaveText([
        "This connection's password",
        "Ops team password",
        "Lab machines (shared by the whole hardware-in-the-loop rack)",
        "Missing shared credential",
        "New shared credential…",
      ]);
      await report.check("editor/password-source-open", VISIBLE_EDITOR);
      // #9757: the last entry opens the Settings create dialog, Kind preset.
      await listbox.getByRole("option", { name: "New shared credential…" }).click();
      const title = page.locator("[data-testid=shared-credential-dialog-title]");
      await expect(title).toHaveText("New shared credential");
      await expect(page.locator("[data-testid=shared-credential-kind]")).toHaveText("Password");
      await report.check("editor/new-shared-credential-dialog", "[role=dialog]");
      await page.keyboard.press("Escape");
      await expect(title).toHaveCount(0);
      await report.finish();
    });

    test("plugin detail tab", async ({ page }, testInfo) => {
      // #6513: an active plugin with folders and a connection policy, one the
      // host disabled after crashes, and one whose manifest no longer validates.
      // #6922: a just-installed native plugin waiting for the native switch,
      // and a JavaScript plugin while frontend plugins are off.
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, { installedPlugins: true });
      await showSidebar(page, "plugins");
      const detail = page.locator("[data-testid=plugin-detail]");
      const cases = [
        { kind: "active", action: "plugin-action-disable", name: "Kubernetes Exec" },
        { kind: "disabled", action: "plugin-action-enable", name: "Syslog Highlighter" },
        { kind: "invalid", action: "plugin-action-uninstall", name: "Old Serial Tools" },
        { kind: "nativeWaiting", action: "plugin-action-open-gate", name: "Docker Exec" },
        { kind: "frontendWaiting", action: "plugin-action-open-gate", name: "Hex Inspector" },
      ] as const;
      for (const { kind, action, name } of cases) {
        await store(page, "selectPlugin", INSTALLED_PLUGIN_IDS[kind]);
        await expect(detail).toContainText(name);
        await expect(detail.locator(`[data-testid=${action}]`)).toBeVisible();
        if (kind === "active") {
          // #6517: the declared folders (resolved) and the connection policy.
          await expect(
            detail.locator("[data-testid=plugin-detail-filesystem-paths] li")
          ).toHaveText([
            "${home}/.kube → /home/visual/.kube",
            "/var/log/kube-exec-with-a-long-folder-name/",
          ]);
          await expect(
            detail.locator("[data-testid=plugin-detail-connection-policy]")
          ).toContainText("max 16 connections, local network allowed");
        }
        if (kind === "disabled") {
          // #6515: why the host disabled it.
          await expect(detail.locator("[data-testid=plugin-detail-disabled-reason]")).toHaveText(
            "Switched off after 3 crashes"
          );
          // #8176: the pill says the row's word for a plugin that crashed.
          await expect(detail.locator("[data-testid=plugin-detail-status]")).toHaveText("Crashed");
          // #8227, #8286: a crash is a failure, red with the octagon on the banner;
          // the pill is the shared danger badge (#9715).
          await expect(detail.locator("[data-testid=plugin-detail-status]")).toHaveClass(
            /ui-badge--danger/
          );
          await expect(
            detail.locator(
              "[data-testid=plugin-detail-disabled-reason-icon] svg[data-icon=failure]"
            )
          ).toHaveCount(1);
        }
        if (kind === "invalid") {
          // #9976: plain words lead; the manifest's raw text waits under Details.
          await expect(detail.locator("[data-testid=plugin-detail-error-summary]")).toHaveText(
            /can't be switched on because its package is invalid\. Uninstall it/
          );
          await expect(detail.locator("[data-testid=plugin-detail-error-details]")).toBeVisible();
          await expect(detail.getByText("unknown permission")).toBeHidden();
          // #8227: the row's failure mark on the pill and the banner, the crossed octagon.
          await expect(
            detail.locator("[data-testid=plugin-detail-status] svg[data-icon=failure]")
          ).toHaveCount(1);
          await expect(
            detail.locator("[data-testid=plugin-detail-error-icon] svg[data-icon=failure]")
          ).toHaveCount(1);
          await expect(detail.locator("[data-testid=plugin-action-retry]")).toHaveCount(0);
        }
        if (kind === "nativeWaiting" || kind === "frontendWaiting") {
          // #6922, #8200: "Blocked" with the next step, not Error with a dead Retry.
          await expect(detail.locator("[data-testid=plugin-detail-status]")).toHaveText("Blocked");
          await expect(detail.locator("[data-testid=plugin-detail-gate-wait]")).toBeVisible();
          // #8227: the amber Blocked "no" sign on the pill and the banner, never "info".
          await expect(
            detail.locator("[data-testid=plugin-detail-status] svg.lucide-ban")
          ).toHaveCount(1);
          await expect(
            detail.locator("[data-testid=plugin-detail-gate-wait-icon] svg.lucide-ban")
          ).toHaveCount(1);
          await expect(detail.locator("svg.lucide-info, svg.lucide-circle-alert")).toHaveCount(0);
          await expect(detail.locator("[data-testid=plugin-action-retry]")).toHaveCount(0);
          await expect(detail.locator("[data-testid=plugin-detail-error]")).toHaveCount(0);
          // The row's one mark is the Blocked mark, named with its reason (#8147, #8200).
          await expect(
            page.locator(`[data-testid=plugin-marker-${INSTALLED_PLUGIN_IDS[kind]}]`)
          ).toHaveAttribute("aria-label", /^Blocked · /);
        }
        await report.check(`plugin/detail-${kind}`, "[data-testid=plugin-detail]");
      }
      // #7160: a tab restored after its plugin was removed elsewhere says so
      // and offers a way back to the plugin list.
      await store(page, "selectPlugin", "removed-elsewhere");
      await expect(detail.locator("[data-testid=plugin-detail-missing]")).toContainText(
        "This plugin is no longer installed."
      );
      await expect(detail.locator("[data-testid=plugin-detail-missing-show-plugins]")).toHaveText(
        "Show plugins"
      );
      await report.check("plugin/detail-missing", "[data-testid=plugin-detail]");
      await report.finish();
    });

    test("first-run empty connections list", async ({ page }, testInfo) => {
      // #6513: nothing saved yet — the list says so and offers a first connection.
      // #6578: one obvious first step. The main area welcomes with the one
      // primary "New connection"; the sidebar shows its compact line, not a
      // second pitch (#9106). Restore from backup is a quiet link beside the
      // import link. No file-manager offer covers either yet.
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, { populated: false });
      await showSidebar(page, "connections");
      const welcome = page.locator("[data-testid=empty-window-state]");
      await expect(welcome).toContainText("Start with a connection");
      await expect(page.locator("[data-testid=empty-window-import-other]")).toBeVisible();
      await expect(page.locator("[data-testid=empty-window-restore]")).toBeVisible();
      // #7199: one muted line names the command palette's key.
      await expect(page.locator("[data-testid=empty-window-palette-hint]")).toContainText(
        /Find any command with .*P/
      );
      // #7198: one muted line says what is sent before the first update check.
      await expect(page.locator("[data-testid=empty-window-privacy]")).toContainText(
        "termiHub checks GitHub for updates automatically."
      );
      await expect(page.locator("button.ui-btn--primary:visible")).toHaveText(["New connection"]);
      await expect(page.locator("[data-testid=connections-empty-state]")).toHaveClass(
        /connections-empty--compact/
      );
      await expect(page.locator("[data-testid=connections-empty-import]")).toHaveCount(0);
      await expect(page.locator("[data-testid=file-manager-offer]")).toHaveCount(0);
      await report.check("main/empty-window-first-run", "[data-testid=empty-window-state]");
      const minWidth = await sidebarMinWidth(page);
      for (const width of SIDEBAR_WIDTHS) {
        await store(
          page,
          "setSidebarWidth",
          width.width === "aria-valuemin" ? minWidth : width.width
        );
        await expect(page.locator("[data-testid=connections-empty-state]")).toBeVisible();
        await report.check(`sidebar/connections-first-run@${width.name}`, "[data-testid=sidebar]");
      }
      await report.finish();
    });

    test("first-use empty sidebar areas share one pattern", async ({ page }, testInfo) => {
      // #6579/#6580: each area shows its icon, "No … yet", what it is for and
      // its first step. Remote agents says what an agent is.
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, {
        populated: false,
        settingsOverrides: { experimentalFeaturesEnabled: true },
      });
      await showSidebar(page, "connections");
      await page.locator("[data-testid=connection-list-remote-agents-toggle]").click();
      await expect(page.locator("[data-testid=remote-agents-none-new-agent]")).toBeVisible();
      await rest(page);
      await report.check("sidebar/remote-agents-empty", "[data-testid=sidebar]");
      for (const [view, button] of [
        ["workspaces", "workspace-empty-new-btn"],
        // Nothing saved yet: its first step is Quick connect, never a second
        // empty list (#9988).
        ["recent-sessions", "recent-sessions-empty-quick-connect"],
        ["network-tools", "network-monitors-empty-new"],
      ] as const) {
        await showSidebar(page, view);
        await expect(page.locator(`[data-testid=${button}]`)).toBeVisible();
        await report.check(`sidebar/${view}-empty`, "[data-testid=sidebar]");
      }
      await report.finish();
    });

    test("plugin update dialog with an access diff", async ({ page }, testInfo) => {
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, { pluginUpdate: true });
      await showSidebar(page, "plugins");
      // The real install-from-file flow: picker → preview → trust → dialog.
      await clickToolbarAction(page, "plugin-install-from-file", "plugin-toolbar-overflow");
      await page.locator("[data-testid=plugin-install-access-more]").waitFor();
      // The "Validating plugin…" toast is dismissed once the preview is in,
      // even though the mocked preview answers at once (#4812).
      await page.getByText("Validating plugin…").waitFor({ state: "hidden" });
      // Which plugin and which version change come first, visible without
      // scrolling at every size, before the trust question (#6475).
      await expect(page.locator("[data-testid=plugin-install-identity]")).toBeInViewport({
        ratio: 1,
      });
      await expect(page.locator("[data-testid=plugin-install-version]")).toHaveText(/→/);
      await report.check("dialog/plugin-update-access-diff", "[role=dialog]");
      // The secondary list of access the update no longer requests.
      const removed = page.locator("[data-testid=plugin-install-access-removed]");
      await removed.scrollIntoViewIfNeeded();
      await report.check("dialog/plugin-update-access-diff-removed", "[role=dialog]");
      await report.finish();
    });

    test("plugin detail confirmations that end sessions", async ({ page }, testInfo) => {
      // #6924: Disable asks first when it ends open sessions, and the Uninstall
      // confirmation also names the saved connections that stop working.
      const report = new SurfaceReport(page, testInfo, win.name);
      const kubeType = `plugin:${INSTALLED_PLUGIN_IDS.active}:kube-exec`;
      await boot(page, {
        installedPlugins: true,
        extraConnections: ["prod-api", "staging-api"].map((name) => ({
          id: `kube-${name}`,
          name,
          folderId: null,
          config: { type: kubeType, config: {} },
        })),
      });
      await showSidebar(page, "plugins");
      for (const pod of ["web-7f9c", "worker-2b1d"]) {
        await store(page, "addTab", pod, kubeType, { type: kubeType, config: {} });
      }
      await store(page, "selectPlugin", INSTALLED_PLUGIN_IDS.active);
      const detail = page.locator("[data-testid=plugin-detail]");
      await expect(detail).toContainText("Kubernetes Exec");

      await detail.locator("[data-testid=plugin-action-disable]").click();
      // A session-ending confirmation is an alertdialog.
      const dialog = page.locator("[role=alertdialog]");
      await expect(dialog).toContainText("Switch off Kubernetes Exec?");
      await expect(dialog).toContainText("This ends its 2 open sessions.");
      await report.check("dialog/plugin-disable-ends-sessions", "[role=alertdialog]");
      await page.locator("[data-testid=plugin-disable-cancel]").click();
      await expect(dialog).toHaveCount(0);

      await detail.locator("[data-testid=plugin-action-uninstall]").click();
      await expect(dialog).toContainText("This ends its 2 open sessions.");
      await expect(dialog).toContainText(
        "2 saved connections use it and will stop working until it is reinstalled."
      );
      await report.check("dialog/plugin-uninstall-impact", "[role=alertdialog]");
      await report.finish();
    });

    test("plugin update dialog over open sessions and a disabled copy", async ({
      page,
    }, testInfo) => {
      // #6924: an update says it ends the open sessions; a disabled plugin is
      // told to stay disabled.
      const report = new SurfaceReport(page, testInfo, win.name);
      const kubeType = `plugin:${INSTALLED_PLUGIN_IDS.active}:kube-exec`;
      await boot(page, { pluginUpdate: true, installedPlugins: true });
      await showSidebar(page, "plugins");
      for (const pod of ["web-7f9c", "worker-2b1d"]) {
        await store(page, "addTab", pod, kubeType, { type: kubeType, config: {} });
      }
      await clickToolbarAction(page, "plugin-install-from-file", "plugin-toolbar-overflow");
      const ends = page.locator("[data-testid=plugin-install-ends-sessions]");
      await ends.waitFor();
      await page.getByText("Validating plugin…").waitFor({ state: "hidden" });
      await expect(ends).toContainText("Updating ends its 2 open sessions");
      await expect(page.locator("[data-testid=plugin-install-stays-disabled]")).toHaveCount(0);
      await ends.scrollIntoViewIfNeeded();
      await report.check("dialog/plugin-update-ends-sessions", "[role=dialog]");
      await report.finish();
    });

    test("plugin update dialog for a disabled plugin", async ({ page }, testInfo) => {
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, {
        pluginUpdate: true,
        answers: {
          list_plugins: INSTALLED_PLUGINS.map((p) =>
            p.manifest.id === INSTALLED_PLUGIN_IDS.active ? { ...p, state: "disabled" } : p
          ),
        },
      });
      await showSidebar(page, "plugins");
      await clickToolbarAction(page, "plugin-install-from-file", "plugin-toolbar-overflow");
      const note = page.locator("[data-testid=plugin-install-stays-disabled]");
      await note.waitFor();
      await page.getByText("Validating plugin…").waitFor({ state: "hidden" });
      await expect(note).toContainText("It stays off");
      await expect(page.locator("[data-testid=plugin-install-ends-sessions]")).toHaveCount(0);
      await note.scrollIntoViewIfNeeded();
      await report.check("dialog/plugin-update-stays-disabled", "[role=dialog]");
      await report.finish();
    });

    test("plugin install dialog for a JavaScript plugin", async ({ page }, testInfo) => {
      // #6923: a protocol parser gets the weak-isolation warning in the same
      // words as Settings ▸ Plugins, and its permission list never reads as
      // "requests no special permissions".
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, { pluginJsInstall: true });
      await showSidebar(page, "plugins");
      await clickToolbarAction(page, "plugin-install-from-file", "plugin-toolbar-overflow");
      const warning = page.locator("[data-testid=plugin-install-frontend-warning]");
      await warning.waitFor();
      await page.getByText("Validating plugin…").waitFor({ state: "hidden" });
      await expect(warning).toContainText(
        "full access to the app and your connections, and only weak isolation"
      );
      await expect(page.locator("[data-testid=plugin-install-native-warning]")).toHaveCount(0);
      await expect(page.locator("[data-testid=plugin-install-perm-title]")).toHaveText(
        "What it says it uses"
      );
      await expect(page.locator("[data-testid=plugin-install-no-perms]")).not.toContainText(
        "no special permissions"
      );
      await report.check("dialog/plugin-install-javascript", "[role=dialog]");
      await report.finish();
    });

    test("empty plugins view leads to the plugin index", async ({ page }, testInfo) => {
      // #6476: with nothing installed the Plugins view says what plugins are,
      // shows no search box, and "Browse plugins…" reaches Settings ▸ Plugins ▸
      // Add a plugin in one click (#6678); Settings ▸ Plugins says nothing is
      // installed and points at the Add a plugin buttons below it, with no
      // button leading away to the sidebar (#8452).
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page);
      await showSidebar(page, "plugins");
      const empty = page.locator("[data-testid=plugin-list-empty]");
      await expect(empty).toContainText("Plugins add connection types and tools.");
      await expect(page.locator("[data-testid=plugin-search]")).toHaveCount(0);
      await report.check("sidebar/plugins-empty", "[data-testid=sidebar]");

      await empty.locator("[data-testid=plugin-browse]").click();
      const browse = page.locator("[data-testid=settings-plugin-catalog]");
      await browse.waitFor();
      await expect(browse.getByRole("heading", { name: "Add a plugin" })).toBeInViewport();
      const settingsEmpty = page.locator("[data-testid=plugin-settings-empty]");
      await expect(settingsEmpty).toContainText("No plugins yet");
      await expect(settingsEmpty).toContainText(
        "Add one with Browse, From file or From URL below."
      );
      await expect(page.locator("[data-testid=plugin-settings-open-view]")).toHaveCount(0);
      // The harness answers an empty index, never a harness error (#9986).
      await expect(page.locator("[data-testid=plugin-catalog-empty]")).toBeVisible();
      await expect(page.locator("[data-testid=plugin-catalog-error]")).toHaveCount(0);
      await report.check("settings/plugins-empty", SETTINGS_PANEL);
      await report.finish();
    });

    test("plugin index that fails to load names its cause", async ({ page }, testInfo) => {
      // #9986: a failed load shows the backend's reason and the next step,
      // not a raw TypeError from the harness.
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, {
        rejects: {
          fetch_plugin_index: {
            kind: "unreachable",
            message:
              "error sending request for url (raw.githubusercontent.com): connection refused",
          },
        },
      });
      await openSettings(page, "plugins");
      const load = page.locator("[data-testid=plugin-catalog-load]");
      await load.click();
      const error = page.locator("[data-testid=plugin-catalog-error]");
      await expect(error).toBeVisible();
      // A failed load never flashes Browse… green (#9995).
      expect(await load.getAttribute("class")).not.toMatch(/ui-btn--success/);
      await error.scrollIntoViewIfNeeded();
      await expect(page.locator("[data-testid=plugin-catalog-error-reason]")).toHaveText(
        "Error sending request for url (raw.githubusercontent.com): connection refused"
      );
      await expect(page.locator("[data-testid=plugin-catalog-error-step]")).toHaveText(
        "You can still install a plugin From file… or From URL…."
      );
      await expect(error).not.toContainText("Cannot read properties");
      await report.check("settings/plugins-index-unreachable", SETTINGS_PANEL);
      await report.finish();
    });

    test("mobaxterm import from settings", async ({ page }, testInfo) => {
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, { mobaxtermImport: true });
      // The real flow: Settings → Import & Migration (with the discovery hint)
      // → Import from MobaXterm… → preview of the found file (#4850).
      await store(page, "openSettingsTab", { category: "import" });
      const hint = page.locator("[data-testid=import-migration-mobaxterm-hint]");
      await hint.getByText("Found MobaXterm configuration at").waitFor();
      // A found source leads "From another tool", so the hint is in view at
      // every captured size without scrolling (#6581).
      await expect(hint).toBeInViewport();
      await report.check(
        "settings/import-mobaxterm-found",
        ".settings-panel:not(.settings-panel--hidden)"
      );
      await page.locator("[data-testid=import-migration-mobaxterm-btn]").click();
      await page.locator("[data-testid=mobaxterm-import-list]").waitFor();
      await report.check("dialog/mobaxterm-import", "[role=dialog]");
      const skipped = page.locator("[data-testid=mobaxterm-import-skipped]");
      await skipped.scrollIntoViewIfNeeded();
      await report.check("dialog/mobaxterm-import-skipped", "[role=dialog]");
      const appearance = page.locator("[data-testid=mobaxterm-import-appearance]");
      await appearance.scrollIntoViewIfNeeded();
      await report.check("dialog/mobaxterm-import-appearance", "[role=dialog]");
      await report.finish();
    });

    test("putty import from settings", async ({ page }, testInfo) => {
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page, { puttyImport: true });
      // Settings → Import & migration with saved PuTTY sessions found → Import
      // from PuTTY… → preview of this computer's sessions (#6583).
      await store(page, "openSettingsTab", { category: "import" });
      const hint = page.locator("[data-testid=import-migration-putty-hint]");
      await hint.getByText("Found 4 PuTTY sessions on this computer.").waitFor();
      // Found PuTTY sessions lead "From another tool".
      await expect(hint).toBeInViewport();
      await report.check(
        "settings/import-putty-found",
        ".settings-panel:not(.settings-panel--hidden)"
      );
      await page.locator("[data-testid=import-migration-putty-btn]").click();
      await page.locator("[data-testid=putty-import-list]").waitFor();
      await report.check("dialog/putty-import", "[role=dialog]");
      const hostKeys = page.locator("[data-testid=putty-import-hostkeys]");
      await hostKeys.scrollIntoViewIfNeeded();
      await report.check("dialog/putty-import-hostkeys", "[role=dialog]");
      await report.finish();
    });

    test("settings section header actions and the create-file prompt", async ({
      page,
    }, testInfo) => {
      // MT-UI-55: at 800x600 the header buttons wrap below the title and stay
      // usable (the audit flags a clipped control), and Create File opens a
      // prompt whose field stays usable.
      const report = new SurfaceReport(page, testInfo, win.name);
      await boot(page);
      await openSettings(page, "external-files");
      await page.getByRole("button", { name: "Create file" }).click();
      await page.locator(".settings-panel__create-prompt").waitFor();
      await report.check("settings/external-files-create-prompt", SETTINGS_PANEL);
      await report.finish();
    });

    for (const { name, action, args, scenario, focus } of STORE_DIALOGS) {
      test(`${name} dialog`, async ({ page }, testInfo) => {
        const report = new SurfaceReport(page, testInfo, win.name);
        await boot(page, scenario);
        await store(page, action, ...args);
        await page.getByRole("dialog").first().waitFor();
        if (focus) await page.getByTestId(focus).focus();
        // MT-CRED-17: the SSH password prompt keeps the same gap above its field.
        const extra = name.startsWith("password-prompt")
          ? await page.evaluate(stackedGapIssues, {
              testIds: [
                ...(name === "password-prompt" ||
                name === "password-prompt-keychain-denied" ||
                name === "password-prompt-shared-credential-missing"
                  ? ["password-prompt-notice"]
                  : []),
                "password-prompt-description",
                "password-prompt-input",
              ],
              minGap: 4,
            })
          : [];
        // The fixture never contradicts itself (#6513): a rejected saved
        // password offers to replace it and never says passwords aren't saved.
        if (name === "password-prompt") {
          await expect(page.locator("[data-testid=password-prompt-save-label]")).toContainText(
            "Replace saved password"
          );
          await expect(page.locator("[data-testid=password-prompt-storage-off]")).toHaveCount(0);
          // Said once (#10237): no "kept", and the footer's "Enter the
          // password" waits for an empty submit.
          await expect(page.getByRole("dialog").first()).not.toContainText("kept");
          await expect(page.locator("[data-testid=password-prompt-save-hint]")).toHaveText(
            "Replaced once this password connects."
          );
          await expect(page.locator("[data-testid=password-prompt-connect-reason]")).toHaveCount(0);
        }
        // A deleted shared credential names the cause and offers the fix (#9754).
        if (name === "password-prompt-shared-credential-missing") {
          const notice = page.locator("[data-testid=password-prompt-notice]");
          await expect(notice).toContainText("shared credential that no longer exists");
          await expect(
            notice.locator("[data-testid=password-prompt-notice-action-edit]")
          ).toHaveText("Edit connection");
        }
        // A keychain that refused the read says so (#6964), naming this
        // platform's store; the OS reason waits behind "Details" (#7183).
        if (name === "password-prompt-keychain-denied") {
          const notice = page.locator("[data-testid=password-prompt-notice]");
          await expect(notice).toHaveText(
            "termiHub couldn't read the saved password from Windows Credential Manager (access denied)."
          );
          await expect(notice).not.toContainText("os error");
          const details = page.locator("[data-testid=password-prompt-notice-details]");
          await expect(details).toContainText("Details");
          await expect(details).not.toHaveAttribute("open", /.*/);
          await expect(details).toContainText("Access is denied. (os error 5)");
        }
        if (name === "password-prompt-storage-off") {
          await expect(page.locator("[data-testid=password-prompt-storage-off]")).toBeVisible();
          await expect(page.locator("[data-testid=password-prompt-notice]")).toHaveCount(0);
        }
        await report.check(`dialog/${name}`, "[role=dialog]", extra);
        await report.finish();
      });
    }
  });
}

/** Expand a collapsible sidebar group by its toggle, if it is collapsed. */
async function expandGroup(page: Page, toggle: string): Promise<void> {
  const button = page.locator(`[data-testid=${toggle}]`);
  await button.waitFor();
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
}

/**
 * One primary on screen (#9989): on an empty profile the window's welcome
 * holds it ("New connection"), so no sidebar view adds a primary of its own.
 */
async function expectOnlyWelcomePrimary(page: Page, where: string): Promise<void> {
  await expect(page.locator("button.ui-btn--primary:visible"), where).toHaveText([
    "New connection",
  ]);
}

/** How far the title of an empty state sits from the sidebar's left edge, in px. */
async function emptyTitleInset(page: Page, empty: string): Promise<number> {
  const sidebar = await page.locator("[data-testid=sidebar]").boundingBox();
  const title = await page.locator(`${empty} .ui-empty__title`).boundingBox();
  if (!sidebar || !title) throw new Error(`${empty}: not laid out`);
  return Math.round(title.x - sidebar.x);
}

/** Boot an empty profile in `theme`, with no tab open. */
async function bootEmpty(page: Page, theme: string, scenario: VisualScenario = {}): Promise<void> {
  await boot(page, { populated: false, ...scenario });
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await settle(page);
}

for (const win of EMPTY_STATE_WINDOWS) {
  for (const theme of THEMES) {
    test.describe(`first use ${win.name} ${theme}`, () => {
      test.use({ viewport: { width: win.width, height: win.height } });
      // Screens land in screens/empty-states/<window>--<theme>/.
      const where = `empty-states/${win.name}--${theme}`;

      test("sidebar empty states", async ({ page }, testInfo) => {
        // #6582: every sidebar a new user opens on an empty profile, with its
        // collapsible groups expanded so their empty states show. Beside the
        // welcome none adds a primary of its own (#9989). Default settings,
        // as a real first launch has them: experimental off (#9986).
        const report = new SurfaceReport(page, testInfo, where);
        await bootEmpty(page, theme, { experimentalOff: true });
        const sidebar = page.locator("[data-testid=sidebar]");
        const cases = [
          { view: "workspaces", empty: "[data-testid=workspace-empty-message]" },
          { view: "recent-sessions", empty: "[data-testid=recent-sessions-empty]" },
          { view: "files", empty: "[data-testid=file-browser-placeholder]" },
          {
            view: "network-tools",
            empty: "[data-testid=network-monitors-section] .ui-empty",
          },
          { view: "services", empty: "[data-testid=services-empty]" },
          { view: "automations", empty: "[data-testid=automation-empty]" },
          { view: "plugins", empty: "[data-testid=plugin-list-empty]" },
        ] as const;
        for (const { view, empty } of cases) {
          await showSidebar(page, view);
          await expect(sidebar.locator(empty)).toBeVisible();
          await expectOnlyWelcomePrimary(page, view);
          await report.check(`sidebar/${view}-empty`, "[data-testid=sidebar]");
        }
        // Recent sessions on a fresh profile starts a connection (#9988).
        await showSidebar(page, "recent-sessions");
        await expect(
          sidebar.locator("[data-testid=recent-sessions-empty-quick-connect]")
        ).toBeVisible();
        await expect(
          sidebar.locator("[data-testid=recent-sessions-empty-show-connections]")
        ).toHaveCount(0);
        // Connections keeps to the rule too, and shows no experimental group.
        await showSidebar(page, "connections");
        await expectOnlyWelcomePrimary(page, "connections");
        await expect(
          sidebar.locator("[data-testid=connection-list-remote-agents-toggle]")
        ).toHaveCount(0);
        // Every compact group empty starts at one inset (#9989).
        await showSidebar(page, "network-tools");
        const monitorsInset = await emptyTitleInset(page, "[data-testid=network-monitors-empty]");
        // Files with no tab open offers a terminal, and this computer (#7099).
        await showSidebar(page, "files");
        await expect(
          sidebar.locator("[data-testid=file-browser-placeholder-new-terminal]")
        ).toBeVisible();
        await expect(
          sidebar.locator("[data-testid=file-browser-placeholder-browse-local]")
        ).toBeVisible();

        // Schedules sit collapsed under the automations: open the group.
        await showSidebar(page, "automations");
        await expandGroup(page, "schedules-section-toggle");
        const schedules = sidebar.locator("[data-testid=schedules-empty]");
        await schedules.scrollIntoViewIfNeeded();
        await expect(schedules).toBeVisible();
        // A fresh profile has no automation: the empty state names it and
        // offers it, and New schedule is off rather than a dead end (#9987).
        await expect(sidebar.locator("[data-testid=schedules-empty-new-automation]")).toBeVisible();
        await expect(sidebar.locator("[data-testid=schedules-empty-new-btn]")).toHaveAttribute(
          "aria-disabled",
          "true"
        );
        await expectOnlyWelcomePrimary(page, "schedules");
        const schedulesInset = await emptyTitleInset(page, "[data-testid=schedules-empty]");
        expect(schedulesInset).toBe(monitorsInset);
        await report.check("sidebar/schedules-empty", "[data-testid=sidebar]");
        // Reached all the same (an automation row's Schedule…), each empty
        // picker of the dialog names its next step.
        await store(page, "openScheduleEditor");
        const editor = page.locator("[data-testid=schedule-editor-dialog]");
        await expect(editor.locator("[data-testid=schedule-editor-new-automation]")).toBeVisible();
        await expect(editor.locator("[data-testid=schedule-editor-new-connection]")).toBeVisible();
        await report.check("dialog/schedule-editor-empty", "[data-testid=schedule-editor-dialog]");
        await page.keyboard.press("Escape");
        await report.finish();
      });

      test("remote agents empty with experimental features on", async ({ page }, testInfo) => {
        // Remote agents are experimental (#8516): a new user sees the group
        // only after turning experimental features on (#9986).
        const report = new SurfaceReport(page, testInfo, where);
        await bootEmpty(page, theme, { settingsOverrides: { experimentalFeaturesEnabled: true } });
        const sidebar = page.locator("[data-testid=sidebar]");
        await showSidebar(page, "network-tools");
        const monitorsInset = await emptyTitleInset(page, "[data-testid=network-monitors-empty]");
        // Remote agents start collapsed on a new profile: open the group.
        await showSidebar(page, "connections");
        await expandGroup(page, "connection-list-remote-agents-toggle");
        const agents = sidebar.locator("[data-testid=remote-agents-none]");
        await agents.scrollIntoViewIfNeeded();
        await expect(agents).toBeVisible();
        await expectOnlyWelcomePrimary(page, "remote agents");
        // Every compact group empty starts at one inset (#9989).
        expect(await emptyTitleInset(page, "[data-testid=remote-agents-none]")).toBe(monitorsInset);
        await report.check("sidebar/remote-agents-empty", "[data-testid=sidebar]");
        await report.finish();
      });

      test("connections full card beside a settings tab", async ({ page }, testInfo) => {
        // With a tab open the welcome is gone, so the empty Connections list
        // makes the pitch itself: the full card with its own first step (#9106).
        const report = new SurfaceReport(page, testInfo, where);
        await bootEmpty(page, theme, { experimentalOff: true });
        await openSettings(page, "general");
        await showSidebar(page, "connections");
        await expect(page.locator("[data-testid=empty-window-state]")).toHaveCount(0);
        const card = page.locator("[data-testid=connections-empty-state]");
        await expect(card).toBeVisible();
        await expect(card).not.toHaveClass(/connections-empty--compact/);
        await expect(card.locator("[data-testid=connections-empty-new-connection]")).toBeVisible();
        await rest(page);
        await report.check("sidebar/connections-empty", "[data-testid=sidebar]");
        await report.finish();
      });

      test("settings empty lists", async ({ page }, testInfo) => {
        // Every Settings list a new user can open is empty and says so, with
        // its next step (#9986), in the one shared look (#10022). The plugin
        // index loads, empty, with no error.
        const report = new SurfaceReport(page, testInfo, where);
        await bootEmpty(page, theme, { experimentalOff: true });
        const cases = [
          { category: "external-files", name: "external-files", empty: "external-files-empty" },
          { category: "trusted-hosts", name: "trusted-hosts", empty: "ssh-trust-empty" },
          { category: "plugins", name: "plugin-index", empty: "plugin-catalog-empty" },
          {
            category: "plugins",
            name: "trusted-publishers",
            empty: "trusted-publishers-empty",
          },
          { category: "editor", name: "file-types", empty: "file-type-custom-empty" },
          { category: "terminal", name: "syntax-highlighting", empty: "syntax-custom-rules-empty" },
          // The last plain-text empty lists, moved to the shared look (#10022).
          // Imported confirmations sit right under the trusted hosts above.
          {
            category: "trusted-hosts",
            name: "imported-confirmations",
            empty: "imported-confirmations-empty",
          },
          {
            category: "shell-integration",
            name: "quick-access-entries",
            empty: "shell-integration-entries-empty",
          },
        ] as const;
        for (const { category, name, empty } of cases) {
          await openSettings(page, category);
          // The index loads on Browse…, as a user asks for it; the shot waits
          // until the button's success flash has passed.
          if (name === "plugin-index") {
            const load = page.locator("[data-testid=plugin-catalog-load]");
            await load.click();
            await expect(load).toHaveText("Refresh");
            await expect(load).not.toHaveClass(/ui-btn--success/);
          }
          const list = page.locator(`${SETTINGS_PANEL} [data-testid=${empty}]`);
          await list.scrollIntoViewIfNeeded();
          await expect(list).toBeVisible();
          await expect(list).toHaveClass(/ui-empty--panel/);
          await expect(page.locator("[data-testid=plugin-catalog-error]")).toHaveCount(0);
          await rest(page);
          await report.check(`settings/${name}-empty`, SETTINGS_PANEL);
        }
        // Three lists show only once their feature is in use: saved passwords
        // and shared credentials while passwords are saved (a keychain with
        // nothing in it yet), allowed programs while local programs are on.
        await bootEmpty(page, theme, {
          experimentalOff: true,
          credentialStore: { mode: "os_keychain", status: "unlocked" },
          localProgramsOn: true,
        });
        const inUse = [
          { category: "security", empty: "saved-connection-secrets-empty" },
          { category: "security", empty: "shared-credentials-empty" },
          { category: "local-programs", empty: "workflow-allowlist-empty" },
        ] as const;
        for (const { category, empty } of inUse) {
          await openSettings(page, category);
          const list = page.locator(`${SETTINGS_PANEL} [data-testid=${empty}]`);
          await list.scrollIntoViewIfNeeded();
          await expect(list).toBeVisible();
          await expect(list).toHaveClass(/ui-empty--panel/);
          await rest(page);
          await report.check(`settings/${empty}`, SETTINGS_PANEL);
        }
        await report.finish();
      });

      test("first launch", async ({ page }, testInfo) => {
        // #6582: what a new user sees first: the empty window with its one
        // first step (#6578) and the empty connections list. The one-time
        // file-manager offer is due, but waits until a connection is saved,
        // so it never covers the start screen (#6578). Beside the welcome the
        // sidebar shows its compact line, not a second pitch (#9106).
        const report = new SurfaceReport(page, testInfo, where);
        // Default settings, as a real first launch has them (#9986).
        await bootEmpty(page, theme, { firstLaunch: true, experimentalOff: true });
        await expect(page.locator("[data-testid=empty-window-new-connection]")).toBeVisible();
        await expect(page.locator("[data-testid=connections-empty-state]")).toHaveClass(
          /connections-empty--compact/
        );
        await expect(
          page.locator("[data-testid=connection-list-remote-agents-toggle]")
        ).toHaveCount(0);
        await report.check("window/first-launch", "body");
        await expect(page.locator("[data-testid=file-manager-offer]")).toHaveCount(0);
        await report.finish();
      });
    });
  }
}

/** One toolbar action as rendered inline: its accessible name and form. */
interface InlineToolbarAction {
  label: string;
  /** Opens a drop-down instead of acting (a sub-menu in the overflow menu). */
  menu: boolean;
  disabled: boolean;
}

/** The inline actions of every width-responsive toolbar in the sidebar, in order. */
async function inlineToolbarActions(page: Page): Promise<InlineToolbarAction[][]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-testid=sidebar] .ui-toolbar")].map((bar) =>
      [
        ...bar.querySelectorAll<HTMLButtonElement>(":scope > button:not(.ui-toolbar__overflow)"),
      ].map((b) => ({
        label: b.getAttribute("aria-label") ?? "",
        menu: b.getAttribute("aria-haspopup") === "menu",
        disabled: b.disabled,
      }))
    )
  );
}

/** The `index`-th toolbar of the sidebar. */
function toolbar(page: Page, index: number) {
  return page.locator("[data-testid=sidebar] .ui-toolbar").nth(index);
}

/**
 * Commands the app sends on its own timer, not because of an action: the
 * services poll's log lines.
 */
const BACKGROUND_COMMANDS = ["record_frontend_log"];

/**
 * What an action visibly did: the IPC commands it sent (intents by kind), the
 * tabs and active tab, open dialogs, toasts, the sidebar view, and the items
 * of the last menu it opened.
 */
async function actionEffect(page: Page, since: number): Promise<unknown> {
  await settle(page);
  await page.waitForTimeout(300);
  return page.evaluate(
    ([mark, background]) => {
      const text = (el: Element) => (el.textContent ?? "").trim().replace(/\s+/g, " ");
      const menus = [...document.querySelectorAll("[role=menu]")];
      const state = window.__visual.store.getState() as unknown as { sidebarView: string };
      return {
        ipc: (window.__VISUAL_INVOKED__ ?? []).slice(mark).filter((c) => !background.includes(c)),
        tabs: [...document.querySelectorAll(".tab:not(.tab--drag-overlay)")].map(text),
        active: [...document.querySelectorAll(".tab--active")].map(text),
        dialogs: [...document.querySelectorAll("[role=dialog], [role=alertdialog]")].map(
          (d) =>
            d.getAttribute("aria-label") ?? text(d.querySelector("h1, h2, h3") ?? d).slice(0, 60)
        ),
        toasts: [...document.querySelectorAll("[data-sonner-toast]")].map(text),
        sidebarView: state.sidebarView,
        menu: menus.length
          ? [...menus[menus.length - 1].querySelectorAll("[role=menuitem]")].map(text)
          : [],
      };
    },
    [since, BACKGROUND_COMMANDS] as const
  );
}

/** How many IPC commands the app has sent so far. */
async function invokedCount(page: Page): Promise<number> {
  return page.evaluate(() => (window.__VISUAL_INVOKED__ ?? []).length);
}

/**
 * Fresh app with `view` open at `width`, with no write still waiting: opening
 * the view starts the debounced layout write (300 ms; `get_settings`,
 * `save_settings`, `settings.replace`), which would otherwise land inside
 * whichever action's IPC window comes next.
 */
async function bootSidebar(page: Page, view: string, width: number | "min"): Promise<void> {
  await boot(page);
  await showSidebar(page, view);
  await store(page, "setSidebarWidth", width === "min" ? await sidebarMinWidth(page) : width);
  await page.evaluate(() => window.__visual.flushWrites());
  await settle(page);
}

/** A sidebar width at which every toolbar shows all its actions labelled. */
const WIDE_SIDEBAR = 560;

test.describe("sidebar overflow menus", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const view of SIDEBARS) {
    test(`${view}: overflow items do what their toolbar buttons do`, async ({ page }) => {
      // MT-UI-53 (#4954): at the minimum width every action a toolbar shows
      // at a wide width is still reachable (inline or in the "…" menu), and
      // each overflow item has the same effect as its button. Each trigger
      // runs on a freshly booted app so the two effects are comparable.
      test.setTimeout(300_000);
      await bootSidebar(page, view, WIDE_SIDEBAR);
      const wide = await inlineToolbarActions(page);
      await store(page, "setSidebarWidth", await sidebarMinWidth(page));
      await settle(page);
      const narrow = await inlineToolbarActions(page);
      expect(narrow.length, "same toolbars at both widths").toBe(wide.length);

      const overflowed: Array<{ bar: number; action: InlineToolbarAction }> = [];
      for (let bar = 0; bar < wide.length; bar++) {
        const trigger = toolbar(page, bar).locator(":scope > .ui-toolbar__overflow");
        if ((await trigger.count()) === 0) {
          expect(narrow[bar], `toolbar ${bar} keeps every action inline`).toEqual(wide[bar]);
          continue;
        }
        await trigger.click();
        const items = await page
          .locator("[role=menu]")
          .last()
          .locator(":scope [role=menuitem]")
          .allInnerTexts();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
        const inline = new Set(narrow[bar].map((a) => a.label));
        for (const action of wide[bar]) {
          if (inline.has(action.label)) continue;
          expect
            .soft(
              // A disabled item says why on a second line (#9152): match its title.
              items.map((t) => t.trim().split("\n")[0].trim()),
              `toolbar ${bar}: "${action.label}" is in the overflow menu`
            )
            .toContain(action.label);
          if (!action.disabled) overflowed.push({ bar, action });
        }
      }
      test.info().annotations.push({
        type: "info",
        description: `${overflowed.length} overflowed action(s) compared`,
      });

      for (const { bar, action } of overflowed) {
        await bootSidebar(page, view, WIDE_SIDEBAR);
        let mark = await invokedCount(page);
        await toolbar(page, bar)
          .locator(":scope > button", { hasNot: page.locator(".ui-toolbar__overflow") })
          .and(page.getByRole("button", { name: action.label, exact: true }))
          .click({ timeout: 10_000 });
        const viaButton = await actionEffect(page, mark);

        await bootSidebar(page, view, "min");
        await toolbar(page, bar)
          .locator(":scope > .ui-toolbar__overflow")
          .click({ timeout: 10_000 });
        mark = await invokedCount(page);
        const item = page
          .locator("[role=menu]")
          .last()
          .getByRole("menuitem", { name: action.label, exact: true });
        // A drop-down action is a sub-menu here: opening it is its effect.
        if (action.menu) await item.press("ArrowRight", { timeout: 10_000 });
        else await item.click({ timeout: 10_000 });
        const viaMenu = await actionEffect(page, mark);
        expect.soft(viaMenu, `"${action.label}" from the overflow menu`).toEqual(viaButton);
      }
    });
  }
});

/** The Settings tab width MT-UI-54 narrows to. */
const NARROW_SETTINGS = 420;

test.describe("narrow settings tab", () => {
  test.use({ viewport: { width: 1024, height: 700 } });

  test("general and sessions settings at a narrow settings tab", async ({ page }, testInfo) => {
    // MT-UI-54: widen the sidebar until the Settings tab is ~420px wide, then
    // the General and Sessions rows must keep their layout without clipping.
    const report = new SurfaceReport(page, testInfo, "narrow-settings");
    await boot(page);
    await openSettings(page, "general");
    const tab = page.locator(".settings-panel").first();
    const sidebar = page.locator("[data-testid=sidebar]");
    const tabWidth = (await tab.boundingBox())?.width ?? 0;
    const sidebarWidth = (await sidebar.boundingBox())?.width ?? 0;
    await store(page, "setSidebarWidth", Math.round(sidebarWidth + tabWidth - NARROW_SETTINGS));
    await settle(page);
    const narrowed = (await tab.boundingBox())?.width ?? 0;
    expect(Math.abs(narrowed - NARROW_SETTINGS), `settings tab is ${narrowed}px wide`).toBeLessThan(
      20
    );
    for (const category of ["general", "sessions"]) {
      await openSettings(page, category);
      await report.check(
        `settings/${category}@narrow`,
        SETTINGS_PANEL,
        await page.evaluate(settingsFieldIssues, SETTINGS_PANEL)
      );
    }
    await report.finish();
  });
});
