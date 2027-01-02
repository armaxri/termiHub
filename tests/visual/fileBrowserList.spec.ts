/**
 * #6648: the sidebar file browser with a populated listing (folders, a
 * symlink, special mode bits, an ACL-marked mode, long names and 529 rows),
 * a multi-selection, the row menu, the delete confirms (#7100: one wording
 * for the sidebar and the transfer view), the Change permissions dialog (special
 * bits, and a mode it cannot parse), Change owner and Create symlink; and the
 * dual-pane transfer view with both panes listed; a file dragged onto a folder
 * and a folder dragged onto itself (#7993: the shared move-into look of
 * ui/row.css, the same as a connection dragged onto a tree folder). #10186: an
 * inline rename refused in the sidebar and in a transfer pane, the Undo toasts
 * of a rename, a dragged move and a move to the Trash (and its Show in Trash
 * fallback), a search that matches nothing, and Move to… on this computer.
 * #10209: the plain "Permissions updated" notification once the dialog closed.
 * Each at the default and the minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts fileBrowserList --workers=1`.
 * The shots land in `test-results/screens/file-browser-list/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "./visualTest";

import {
  boot,
  type ByDesign,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  settle,
  showSidebar,
  store,
} from "./captureKit";
import { LINK_TARGET_CUT, LISTING_NAMES, listingIn } from "./harness/fileListing";
import type { VisualScenario } from "./harness/mockBackend";
import { sizeSidebarToMin } from "./sidebarSize";
import { MIN_TRUNCATED_CRUMB_WIDTH } from "../../app/src/utils/fileBrowserNav";

const SIDEBAR = id("sidebar");
const DIALOG = "[role=dialog]";
const CONFIRM = id("confirm-delete-dialog");
const MENU = "[role=menu]";
const TRANSFER_VIEW = id("transfer-view");

const STATES = {
  list: "Browse a home folder with many files: can I tell folders, links and modes apart?",
  "row-hover": "Point at a file: do its name and size stay readable beside its actions?",
  "row-selected": "Select a file: do its name and size stay readable beside its actions?",
  "multi-select": "Select a range of files: how many are selected, and is it clear which?",
  "row-menu": "Open a file's actions: can I find permissions, owner and symlink?",
  "permissions-special": "Change the mode of a setuid/setgid program: are the special bits shown?",
  "permissions-unknown": "Change the mode of a file with an ACL: is it clear why no bits are set?",
  owner: "Change a file's owner.",
  "permissions-undo":
    "Apply a new mode: does the notification say what changed and offer Undo, as a rename does?",
  "permissions-updated":
    "Apply a mode to a file with an ACL: once the dialog closes, does a notification say it worked?",
  symlink: "Create a symlink to a file.",
  "transfer-view": "Copy between this computer and a server: both sides listed side by side.",
  "delete-folder":
    "Delete a folder: does it say the folder goes with its contents and cannot be undone?",
  "delete-many": "Delete several files: which ones go, and is it permanent?",
  "drop-over": "Drag a file onto a folder: is it clear which folder it lands in?",
  "drop-refused": "Drag a folder onto itself: is it clear the drop is refused?",
  "transfer-delete-remote":
    "Delete a folder on a server from the transfer view: which host, and is it permanent?",
  "path-bar-min": "In the narrowest sidebar, deep in a long path: which folder am I in?",
  "new-folder-clash":
    "Name a new folder after one that exists: is it clear why it is refused, and where?",
  "transfer-new-folder-invalid":
    "Name a new folder with a slash in the transfer view: does it look like the sidebar's field?",
  "empty-folder": "Open an empty folder: is it clear it is empty, and what can I do here?",
  "hidden-only":
    "Open a folder of only dotfiles with hidden files off: is it clear it is not empty?",
  "transfer-empty":
    "In the transfer view, one side holds only hidden items, the other nothing: do both say so?",
  "rename-clash":
    "Rename a file to a name that exists: is the field in the row, and is it clear why not?",
  "rename-undo": "Rename a file: does the notification say what changed and offer Undo?",
  "move-undo": "Drag a file into a folder: does the notification say where it went and offer Undo?",
  "trash-undo": "Delete a file: does the notification say it went to the Trash and offer Undo?",
  "trash-show":
    "Delete a file the Trash cannot put back: does the notification still say where it is?",
  "search-no-match":
    "Search for a name no file has: is it clear nothing matched, and how to clear it?",
  "transfer-rename-invalid":
    "Rename a file on a server to a name with a slash: is it refused in the row, like the sidebar?",
  "move-to-local": "Move a file on this computer to another folder: can I type or browse for one?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("file-browser-list", STATES);

const LOCAL_DIR = "/home/visual";
const REMOTE_DIR = "/srv/app";

/** A live local terminal gives the file browser its local mode (#5591). */
const SCENARIO: VisualScenario = {
  terminal: true,
  fileListing: true,
  answers: { local_list_dir: listingIn(LOCAL_DIR) },
};

/** The transfer view's remote pane lists an SSH session (a type that browses files). */
const TRANSFER_SCENARIO: VisualScenario = {
  terminal: true,
  builtinTypes: true,
  answers: {
    local_list_dir: listingIn(LOCAL_DIR),
    session_list_files: listingIn(REMOTE_DIR),
  },
};

test.beforeAll(() => CAPTURES.writeIndex());

/** The drag preview follows the pointer, so it lies over the row it is dropped on. */
const DRAG_PREVIEW_OVER_TARGET: ByDesign = {
  kind: "text-overlap",
  // "Move … into …" (its label span, #8932), or over a refused target the
  // refusal "Can't move …" (#8317).
  match:
    /^(?:span|\[data-testid=file-browser-drag-chip-label\]) "(?:Move|Can't move) “.*" — text "(?:Move|Can't move).*" overlaps \[data-testid=file-row-/,
  why: "the drag preview under the pointer covers the folder row it would land in",
};

const row = (name: string) => id(`file-row-${name}`);

/** The plain "Permissions updated" notification (#10209). */
const PERMISSIONS_UPDATED = '[data-sonner-toast][data-type="success"]';

/**
 * #10208: the rename row holds its field and the line under it, and the row
 * below starts under that row instead of lying beneath the error line.
 */
async function expectRenameRowClear(page: Page, fieldTestId: string): Promise<void> {
  const m = await page.locator(id(fieldTestId)).evaluate((field) => {
    const slot = field.closest<HTMLElement>(".file-list__rename")!;
    const slotBox = slot.getBoundingClientRect();
    const inSlot = [...slot.querySelectorAll<HTMLElement>("*")].map(
      (el) => el.getBoundingClientRect().bottom
    );
    // The first row drawn below the rename row's top, in the same list.
    const list = slot.parentElement!;
    const below = [...list.querySelectorAll<HTMLElement>(".file-list__slot")]
      .map((el) => el.getBoundingClientRect())
      .filter((b) => b.height > 0 && b.top > slotBox.top)
      .sort((a, b) => a.top - b.top)[0];
    return {
      slotBottom: slotBox.bottom,
      contentBottom: Math.max(...inSlot),
      nextTop: below?.top ?? null,
    };
  });
  expect(m.contentBottom, "the field and its line fit in the rename row").toBeLessThanOrEqual(
    m.slotBottom + 0.5
  );
  expect(m.nextTop, "a row follows the renamed one").not.toBeNull();
  expect(m.nextTop!, "the next row starts below the rename row").toBeGreaterThanOrEqual(
    m.slotBottom - 0.5
  );
}

/** A folder of only dotfiles (#8805): `~/.ssh`-like, empty while hidden files are off. */
const HIDDEN_ONLY = (dir: string) => listingIn(dir).filter((e) => e.name.startsWith("."));

/**
 * Boot with a local terminal and show its listing in the Files sidebar.
 * `answers` adds to (or replaces) the scenario's mock answers.
 */
async function openFiles(
  page: Page,
  theme: string,
  path?: string,
  answers: Record<string, unknown> = {}
): Promise<void> {
  const scenario = { ...SCENARIO, answers: { ...SCENARIO.answers, ...answers } };
  await boot(page, path ? { ...scenario, fileBrowserPath: path } : scenario, theme);
  await store(
    page,
    "addTab",
    "Shell",
    "local",
    { type: "local", config: {} },
    {
      contentType: "terminal",
    }
  );
  await showSidebar(page, "files");
  await page.locator(row(LISTING_NAMES.notes)).waitFor();
}

/**
 * #6661: a symlink row's name has priority over its "→ target" hint. The name
 * `current` shows whole; the target gives way first, cut in its middle so its
 * last segment stays, and still shows its arrow.
 */
async function expectLinkNameWhole(page: Page): Promise<void> {
  const link = LISTING_NAMES.symlink;
  const m = await page.locator(row(link)).evaluate((rowEl) => {
    const name = rowEl.querySelector<HTMLElement>(".file-browser__name")!;
    const target = rowEl.querySelector<HTMLElement>(".file-browser__symlink-target")!;
    const tail = target.querySelector<HTMLElement>(".ui-truncate__tail");
    const arrow = target.querySelector<HTMLElement>(".file-browser__symlink-arrow")!;
    const box = (el: Element) => el.getBoundingClientRect();
    return {
      text: name.textContent,
      nameCut: name.scrollWidth > name.clientWidth,
      nameRight: box(name).right,
      targetLeft: box(target).left,
      targetRight: box(target).right,
      arrowRight: box(arrow).right,
      tail: tail?.textContent ?? null,
      tailRight: tail ? box(tail).right : null,
    };
  });
  expect(m.text, "the link's own name").toBe(link);
  expect(m.nameCut, `"${link}" is shown whole, not cut for its target`).toBe(false);
  expect(m.nameRight, "the target starts after the name").toBeLessThanOrEqual(m.targetLeft);
  expect(m.arrowRight, "the target keeps its arrow").toBeLessThanOrEqual(m.targetRight + 0.5);
  // When the target is cut in its middle, its last segment is the part kept.
  expect(m.tail, "the target's kept end").toBe("2026.12.1");
}

/** The product run's long-path step (#8119): five long folders, a short current one. */
const DEEP_SHORT_LEAF = `${LOCAL_DIR}/breadcrumb-deep/${Array.from(
  { length: 5 },
  (_, i) => `${i + 1}-a-rather-long-folder-name-for-the-path-bar-check`
).join("/")}/breadcrumb-leaf`;
/** The same depth with a current folder wider than the narrowest bar. */
const DEEP_LONG_LEAF = `${LOCAL_DIR}/breadcrumb-deep/a-current-folder-name-much-wider-than-the-narrowest-path-bar`;

/** What the path bar shows, measured in the page (#8119). */
interface PathBarReport {
  leafText: string;
  /** The current folder shows its whole name (no cut head, nothing clipped). */
  leafWhole: boolean;
  /** Visible width of the current folder's text. */
  leafWidth: number;
  /** Pairs of visible segments that overlap, and segments that leave the bar. */
  overlaps: string[];
  outside: string[];
  /** The "…" is rendered. */
  fold: boolean;
}

async function measurePathBar(page: Page): Promise<PathBarReport> {
  return page.locator(id("file-browser-current-path")).evaluate((nav) => {
    const box = (el: Element) => el.getBoundingClientRect();
    const groups = Array.from(
      nav.querySelectorAll<HTMLElement>(":scope > .file-browser__crumb-group")
    );
    const name = (el: Element) => (el.textContent ?? "").trim() || "?";
    const overlaps: string[] = [];
    const outside: string[] = [];
    const bar = box(nav);
    groups.forEach((g, i) => {
      const b = box(g);
      if (b.left < bar.left - 0.5 || b.right > bar.right + 0.5) outside.push(name(g));
      const next = groups[i + 1];
      if (next && box(next).left < b.right - 0.5) overlaps.push(`${name(g)} / ${name(next)}`);
    });
    const leaf = groups[groups.length - 1].querySelector<HTMLElement>(".file-browser__crumb")!;
    const head = leaf.querySelector<HTMLElement>(".file-browser__crumb-head");
    return {
      leafText: leaf.getAttribute("aria-label") ?? name(leaf),
      leafWhole:
        !head && leaf.scrollWidth <= leaf.clientWidth + 1 && box(leaf).right <= bar.right + 0.5,
      leafWidth: Math.min(box(leaf).right, bar.right) - box(leaf).left,
      overlaps,
      outside,
      fold: !!nav.querySelector("[data-testid=file-browser-crumb-overflow]"),
    };
  });
}

/**
 * #8112: a row's name, Modified, Size and "…" button each keep their own room,
 * at rest, hovered and selected: nothing (once the permissions) is drawn over
 * the name or in place of the Size column. A column the width hides is skipped.
 */
async function expectRowColumnsApart(page: Page, name: string, state: string): Promise<void> {
  const m = await page.locator(row(name)).evaluate((option) => {
    const wrapper = option.closest<HTMLElement>(".file-list__row")!;
    const shown = (el: Element | null): el is HTMLElement =>
      !!el && el.getClientRects().length > 0 && getComputedStyle(el).display !== "none";
    const rect = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right };
    };
    const parts: { part: string; left: number; right: number }[] = [];
    const add = (part: string, el: Element | null) => {
      if (shown(el)) parts.push({ part, ...rect(el) });
    };
    add("name", option.querySelector(".file-browser__name"));
    add("modified", option.querySelector(".file-browser__modified"));
    add("size", option.querySelector(".file-browser__size"));
    const menu = wrapper.querySelector<HTMLElement>(".file-list__menu-reveal");
    if (menu && Number(getComputedStyle(menu).opacity) > 0) add("menu", menu);
    const size = option.querySelector<HTMLElement>(".file-browser__size");
    return {
      parts,
      sizeText: shown(size) ? (size?.textContent ?? "") : null,
      permissions: wrapper.querySelectorAll(".file-browser__permissions").length,
      nameText: option.querySelector(".file-browser__name")?.textContent ?? "",
    };
  });
  expect(m.nameText, `${state}: the row names its file`).toBe(name);
  expect(m.permissions, `${state}: the row draws no permissions`).toBe(0);
  if (m.sizeText !== null) expect(m.sizeText, `${state}: the size stays shown`).not.toBe("");
  for (let i = 0; i < m.parts.length; i++) {
    for (let j = i + 1; j < m.parts.length; j++) {
      const [a, b] = [m.parts[i], m.parts[j]];
      const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      expect(overlap, `${state}: ${a.part} and ${b.part} must not overlap`).toBeLessThanOrEqual(
        0.5
      );
    }
  }
}

/** Open a row's "…" menu. */
async function openRowMenu(page: Page, name: string): Promise<void> {
  await page.locator(row(name)).hover();
  await page.locator(id(`file-row-menu-${name}`)).click();
  await page.locator(MENU).waitFor();
}

/**
 * The open menu shows every item without scrolling (#8933): it does not
 * scroll, and its last item ends inside the menu and the window.
 */
async function expectMenuWhole(page: Page): Promise<void> {
  const fit = await page.locator(MENU).evaluate((menu) => {
    const items = menu.querySelectorAll("[role=menuitem]");
    const last = items[items.length - 1]?.getBoundingClientRect();
    const box = menu.getBoundingClientRect();
    return {
      overflow: menu.scrollHeight - menu.clientHeight,
      lastBottom: last?.bottom ?? 0,
      menuBottom: box.bottom,
      windowBottom: window.innerHeight,
    };
  });
  expect(fit.overflow, "the row menu must not scroll").toBeLessThanOrEqual(1);
  expect(fit.lastBottom, "the last item must end inside the menu").toBeLessThanOrEqual(
    fit.menuBottom + 0.5
  );
  expect(fit.menuBottom, "the menu must end inside the window").toBeLessThanOrEqual(
    fit.windowBottom + 0.5
  );
}

/** Open a row's menu and pick one of its items. */
async function pickRowAction(page: Page, name: string, action: string): Promise<void> {
  await openRowMenu(page, name);
  await page.locator(id(`file-menu-${action}`)).click();
  await page.locator(DIALOG).waitFor();
}

/**
 * Press on `from`'s row and hold the drag over `to`'s row (the pointer stays
 * down so the shot shows the drop look; the caller releases it).
 */
async function holdDragOver(page: Page, from: string, to: string): Promise<void> {
  const a = (await page.locator(row(from)).boundingBox())!;
  const b = (await page.locator(row(to)).boundingBox())!;
  await page.mouse.move(a.x + 40, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 60, a.y + a.height / 2, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
}

/**
 * Open the transfer view on an SSH terminal's session and wait for both panes.
 * `empty` lists only hidden items on the local side and nothing on the remote
 * side, with hidden files off (#8805).
 */
async function openTransferView(page: Page, theme: string, empty = false): Promise<void> {
  await boot(
    page,
    empty
      ? {
          ...TRANSFER_SCENARIO,
          answers: { local_list_dir: HIDDEN_ONLY(LOCAL_DIR), session_list_files: [] },
        }
      : TRANSFER_SCENARIO,
    theme
  );
  if (empty) await store(page, "updateLayoutConfig", { showHiddenFiles: false });
  await store(
    page,
    "addTab",
    "build.example.com",
    "ssh",
    { type: "ssh", config: { host: "build.example.com", port: 22, username: "ci" } },
    { contentType: "terminal" }
  );
  const tabId = await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      tabContent: Record<string, { id: string; contentType: string; sessionId?: string | null }>;
    };
    return Object.values(state.tabContent).find((t) => t.contentType === "terminal")?.id ?? null;
  });
  expect(tabId, "the SSH terminal tab").not.toBeNull();
  await expect
    .poll(() =>
      page.evaluate((tid) => {
        const state = window.__visual.store.getState() as unknown as {
          tabContent: Record<string, { sessionId?: string | null }>;
        };
        return state.tabContent[tid as string]?.sessionId ?? null;
      }, tabId)
    )
    .not.toBeNull();
  await store(page, "openTransferViewTab", {
    remoteTabId: tabId,
    localPath: LOCAL_DIR,
    remotePath: REMOTE_DIR,
  });
  const view = page.locator(TRANSFER_VIEW);
  await view.waitFor();
  if (empty) return;
  await expect(view.getByText(LISTING_NAMES.notes)).toHaveCount(2);
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`file browser list at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("listing, selection and row menu", async ({ page }) => {
        await openFiles(page, theme);
        await restPointer(page);
        await CAPTURES.shoot(page, "list", win, theme, SIDEBAR, [LINK_TARGET_CUT]);
        await expectLinkNameWhole(page);
        // #7145: hidden entries are listed by default, with a dimmed name.
        for (const name of [LISTING_NAMES.hiddenDir, LISTING_NAMES.hiddenFile]) {
          await expect(page.locator(`${row(name)} .file-browser__name`)).toHaveClass(
            /file-browser__name--hidden/
          );
        }
        await expect(
          page.locator(`${row(LISTING_NAMES.notes)} .file-browser__name`)
        ).not.toHaveClass(/file-browser__name--hidden/);

        await page.locator(row(LISTING_NAMES.setuid)).click();
        await page.locator(row(LISTING_NAMES.report)).click({ modifiers: ["Shift"] });
        await expect(page.locator(id("file-browser-selected-count"))).toContainText("3 selected");
        // #10047: the line sits above the rows, under the column header.
        const lineBox = (await page.locator(id("file-browser-selected-count")).boundingBox())!;
        const headerBox = (await page.locator(".file-browser__columns").boundingBox())!;
        const listBox = (await page.locator(id("file-browser-list")).boundingBox())!;
        expect(lineBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height - 1);
        expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(listBox.y + 1);
        await restPointer(page);
        await CAPTURES.shoot(page, "multi-select", win, theme, SIDEBAR, [LINK_TARGET_CUT]);

        await page.keyboard.press("Escape");
        await openRowMenu(page, LISTING_NAMES.setuid);
        await expect(page.locator(id("file-menu-permissions"))).toBeVisible();
        // #8112: the mode lives in the menu, not on the row.
        await expect(page.locator(id("file-menu-permissions-mode"))).toHaveText("-rwsr-sr-x");
        await expect(page.locator(id("file-menu-owner"))).toBeVisible();
        await expect(page.locator(id("file-menu-symlink"))).toBeVisible();
        // #9876: a local file's menu starts with Edit and copies elsewhere
        // only by Copy to…. #8933: it is shown in its folder, and its whole
        // menu fits the minimum window: Delete permanently never hides behind
        // a scroll arrow.
        await expect(page.locator('[role="menuitem"]').first()).toHaveAttribute(
          "data-testid",
          "file-menu-edit"
        );
        await expect(page.locator(id("file-menu-download"))).toHaveCount(0);
        await expect(page.locator(id("file-menu-copy-to"))).toBeVisible();
        await expect(page.locator(id("file-menu-open-in-explorer"))).toBeVisible();
        await settle(page);
        await expectMenuWhole(page);
        await CAPTURES.shoot(page, "row-menu", win, theme, MENU);
      });

      test("a hovered or selected row keeps its name and size (#8112)", async ({ page }) => {
        await openFiles(page, theme);
        const file = LISTING_NAMES.notes;
        await restPointer(page);
        await expectRowColumnsApart(page, file, "at rest");

        await page.locator(row(file)).hover();
        await settle(page);
        await expectRowColumnsApart(page, file, "hovered");
        await CAPTURES.shoot(page, "row-hover", win, theme, SIDEBAR, [LINK_TARGET_CUT]);

        await page.locator(row(file)).click();
        await restPointer(page);
        await expectRowColumnsApart(page, file, "selected");
        await page.locator(row(file)).hover();
        await settle(page);
        await expectRowColumnsApart(page, file, "selected and hovered");
        await restPointer(page);
        await CAPTURES.shoot(page, "row-selected", win, theme, SIDEBAR, [LINK_TARGET_CUT]);
      });

      test("permissions, owner and symlink dialogs", async ({ page }) => {
        await openFiles(page, theme);

        await pickRowAction(page, LISTING_NAMES.setuid, "permissions");
        await expect(page.locator(id("permissions-octal"))).toHaveValue("6755");
        await restPointer(page);
        await CAPTURES.shoot(page, "permissions-special", win, theme, DIALOG);
        await page.locator(id("permissions-cancel")).click();

        await pickRowAction(page, LISTING_NAMES.acl, "permissions");
        await expect(page.locator(id("permissions-unknown"))).toBeVisible();
        // The note names the ACL instead of claiming it could not read it (#8318).
        await expect(page.locator(id("permissions-unknown"))).toContainText(
          "This file has extra access rules (an ACL, the + in -rw-r-----+)"
        );
        await expect(page.locator(id("permissions-unknown"))).not.toContainText("Could not read");
        await expect(page.locator(id("permissions-grid"))).toHaveAttribute("data-disabled", "true");
        // Disabled boxes and their headings read as unavailable: the
        // headings and the boxes' borders take the shared --text-disabled.
        const disabled = await page.evaluate(() => {
          const probe = document.createElement("span");
          probe.style.color = "var(--text-disabled)";
          document.body.appendChild(probe);
          const color = getComputedStyle(probe).color;
          probe.remove();
          return color;
        });
        await expect(page.locator(`${id("permissions-grid")} th[scope=row]`).first()).toHaveCSS(
          "color",
          disabled
        );
        await expect(page.locator(id("perm-owner-read"))).toHaveCSS("border-top-color", disabled);
        await expect(page.locator(id("permissions-apply"))).toBeDisabled();
        await restPointer(page);
        await CAPTURES.shoot(page, "permissions-unknown", win, theme, DIALOG);
        await page.locator(id("permissions-cancel")).click();

        await pickRowAction(page, LISTING_NAMES.notes, "owner");
        // The dialog says who owns the file now and takes a name (#8318).
        await expect(page.locator(id("owner-current"))).toHaveText("Now: arne (1001) / staff (20)");
        await page.locator(id("owner-uid")).fill("www-data");
        await expect(page.locator(id("owner-uid-error"))).toHaveCount(0);
        await expect(page.locator(id("owner-apply"))).toBeEnabled();
        await restPointer(page);
        await CAPTURES.shoot(page, "owner", win, theme, DIALOG);
        await page.locator(id("owner-cancel")).click();

        await pickRowAction(page, LISTING_NAMES.report, "symlink");
        await page.locator(id("symlink-name")).fill("latest-report.pdf");
        await restPointer(page);
        await CAPTURES.shoot(page, "symlink", win, theme, DIALOG);
        await page.locator(id("symlink-cancel")).click();

        // Apply offers the shared file Undo toast, the same as a rename's (#10181).
        await pickRowAction(page, LISTING_NAMES.setuid, "permissions");
        await page.locator(id("permissions-octal")).fill("755");
        await page.locator(id("permissions-apply")).click();
        await expect(page.locator(DIALOG)).toHaveCount(0);
        await expect(page.locator(id("file-move-undo"))).toContainText("changed to rwxr-xr-x");
        await expect(page.locator(id("file-move-undo-undo"))).toBeVisible();
        await restPointer(page);
        await CAPTURES.shoot(page, "permissions-undo", win, theme, id("file-move-undo"));

        // The old mode of a file with an ACL is unknown, so there is no Undo:
        // the plain notification is raised once the dialog has closed (#10209).
        // A fresh start, so the Undo toast above does not stack over it.
        await openFiles(page, theme);
        await pickRowAction(page, LISTING_NAMES.acl, "permissions");
        await page.locator(id("permissions-octal")).fill("640");
        await page.locator(id("permissions-apply")).click();
        await expect(page.locator(DIALOG)).toHaveCount(0);
        const updated = page.locator(PERMISSIONS_UPDATED);
        await expect(updated).toContainText(`Permissions updated for “${LISTING_NAMES.acl}”`);
        // One notification: the plain one, not beside an Undo toast.
        await expect(
          page.locator("[data-sonner-toast]", { hasText: LISTING_NAMES.acl })
        ).toHaveCount(1);
        await restPointer(page);
        await CAPTURES.shoot(page, "permissions-updated", win, theme, PERMISSIONS_UPDATED);
      });

      test("delete confirms say what goes, that it is permanent, and where", async ({ page }) => {
        await openFiles(page, theme);
        // A danger confirm is an alertdialog (ConfirmDialog), not a plain dialog.
        const dialog = page.locator(CONFIRM);

        await openRowMenu(page, "projects");
        // A local Delete goes to the Trash without asking; the permanent one asks (#8802).
        await page.locator(id("file-menu-delete-permanently")).click();
        await dialog.waitFor();
        await expect(dialog).toContainText("Permanently delete “projects”?");
        await expect(dialog).toContainText("The folder is deleted with everything in it.");
        await expect(dialog).toContainText("so this cannot be undone.");
        await expect(dialog).not.toContainText("directory");
        await restPointer(page);
        await CAPTURES.shoot(page, "delete-folder", win, theme, CONFIRM);
        await page.locator(id("confirm-delete-cancel")).click();

        await page.locator(row(LISTING_NAMES.setuid)).click();
        await page.locator(row(LISTING_NAMES.report)).click({ modifiers: ["Shift"] });
        await page.keyboard.press("Shift+Delete");
        await dialog.waitFor();
        await expect(dialog).toContainText("Permanently delete 3 items?");
        await expect(dialog).toContainText("They skip the");
        await restPointer(page);
        await CAPTURES.shoot(page, "delete-many", win, theme, CONFIRM);
        await page.locator(id("confirm-delete-cancel")).click();

        await openTransferView(page, theme);
        await page.locator(id("transfer-pane-remote-row-projects")).click({ button: "right" });
        await page.locator(id("transfer-pane-remote-menu-delete")).click();
        await dialog.waitFor();
        await expect(dialog).toContainText("Permanently delete “projects” on ");
        await expect(dialog).toContainText("has no Trash, so this cannot be undone.");
        await restPointer(page);
        await CAPTURES.shoot(page, "transfer-delete-remote", win, theme, CONFIRM);
      });

      test("new folder names are checked in an inline row (#8803)", async ({ page }) => {
        await openFiles(page, theme);
        // The list's own menu (its empty space), opened on the list itself:
        // a full listing leaves no empty space to right-click.
        const list = page.locator(id("file-browser-list"));
        const box = (await list.boundingBox())!;
        await list.dispatchEvent("contextmenu", {
          bubbles: true,
          clientX: box.x + box.width / 2,
          clientY: box.y + box.height - 8,
        });
        await page.locator(id("context-bg-new-folder")).click();
        const field = page.locator(id("file-browser-new-folder-input"));
        await expect(field).toBeFocused();
        await expect(field).toHaveAccessibleName("New folder name");
        await field.fill("projects");
        await field.press("Enter");
        await expect(page.locator(id("inline-rename-error"))).toHaveText(
          "“projects” already exists here."
        );
        await expect(field).toHaveValue("projects");
        await restPointer(page);
        await CAPTURES.shoot(page, "new-folder-clash", win, theme, SIDEBAR, [LINK_TARGET_CUT]);

        await openTransferView(page, theme);
        // New folder is the list's empty-space menu, not a row's (#9714).
        const paneList = page.locator(id("transfer-pane-remote-list"));
        const paneBox = (await paneList.boundingBox())!;
        await paneList.dispatchEvent("contextmenu", {
          bubbles: true,
          clientX: paneBox.x + paneBox.width / 2,
          clientY: paneBox.y + paneBox.height - 8,
        });
        await page.locator(id("transfer-pane-remote-menu-new-folder")).click();
        const paneField = page.locator(id("transfer-pane-remote-new-folder-input"));
        await expect(paneField).toBeFocused();
        await expect(page.locator(DIALOG)).toHaveCount(0);
        await paneField.fill("a/b");
        await paneField.press("Enter");
        await expect(page.locator(id("inline-rename-error"))).toHaveText(
          "A name cannot contain / or \\."
        );
        await restPointer(page);
        await CAPTURES.shoot(page, "transfer-new-folder-invalid", win, theme, TRANSFER_VIEW);
      });

      test("an empty folder and a folder of only hidden items (#8805)", async ({ page }) => {
        const openFolder = async (entries: unknown[], hideDotfiles: boolean) => {
          await boot(page, { ...SCENARIO, answers: { local_list_dir: entries } }, theme);
          if (hideDotfiles) await store(page, "updateLayoutConfig", { showHiddenFiles: false });
          await store(
            page,
            "addTab",
            "Shell",
            "local",
            { type: "local", config: {} },
            {
              contentType: "terminal",
            }
          );
          await showSidebar(page, "files");
          await page.locator(id("file-browser-empty")).waitFor();
        };
        const title = (scope: string) => page.locator(`${scope} .ui-empty__title`);

        await openFolder([], false);
        await expect(title(id("file-browser-empty"))).toHaveText("This folder is empty");
        for (const action of ["new-file", "new-folder"]) {
          await expect(page.locator(id(`file-browser-empty-${action}`))).toBeVisible();
        }
        await restPointer(page);
        await CAPTURES.shoot(page, "empty-folder", win, theme, SIDEBAR);

        await openFolder(HIDDEN_ONLY(LOCAL_DIR), true);
        await expect(title(id("file-browser-empty"))).toHaveText("Only hidden items here");
        await expect(page.locator(id("file-browser-empty"))).toContainText("2 hidden items");
        await restPointer(page);
        await CAPTURES.shoot(page, "hidden-only", win, theme, SIDEBAR);
        await page.locator(id("file-browser-empty-show-hidden")).click();
        await expect(page.locator(row(LISTING_NAMES.hiddenFile))).toBeVisible();

        await openTransferView(page, theme, true);
        await expect(title(id("transfer-pane-local-empty"))).toHaveText("Only hidden items here");
        await expect(title(id("transfer-pane-remote-empty"))).toHaveText("This folder is empty");
        await expect(page.locator(id("transfer-pane-remote-empty-new-folder"))).toBeVisible();
        await restPointer(page);
        await CAPTURES.shoot(page, "transfer-empty", win, theme, TRANSFER_VIEW);
      });

      test("a drag shows the shared move-into look (#7993)", async ({ page }) => {
        await openFiles(page, theme);
        const folder = row("projects");

        // A file over a folder: the dashed accent outline, the shared preview.
        await holdDragOver(page, LISTING_NAMES.notes, "projects");
        await expect(page.locator(folder)).toHaveAttribute("data-drop-highlight", "valid");
        await expect(page.locator(`.ui-row--drop-over:has(> ${folder})`)).toHaveCount(1);
        await expect(page.locator(".ui-row--dragging")).toHaveCount(1);
        // The chip names the target and offers the copy modifier (#8932).
        await expect(page.getByTestId("file-browser-drag-chip-label")).toHaveText(
          `Move “${LISTING_NAMES.notes}” into “projects”`
        );
        await expect(page.getByTestId("file-browser-drag-chip-copy-hint")).toBeVisible();
        await CAPTURES.shoot(page, "drop-over", win, theme, SIDEBAR, [
          LINK_TARGET_CUT,
          DRAG_PREVIEW_OVER_TARGET,
        ]);
        await page.keyboard.press("Escape");
        await page.mouse.up();
        await expect(page.locator(".ui-row--drop-over")).toHaveCount(0);

        // A folder over itself: the dashed error outline and a refused chip.
        await holdDragOver(page, "projects", "projects");
        await expect(page.locator(folder)).toHaveAttribute("data-drop-highlight", "invalid");
        await expect(page.locator(`.ui-row--drop-refused:has(> ${folder})`)).toHaveCount(1);
        // The chip says the drop is refused and why, not "Move" (#8317).
        const chip = page.getByTestId("file-browser-drag-chip");
        await expect(chip).toHaveText("Can't move “projects” into itself");
        await expect(chip).toHaveClass(/ui-drag-preview--refused/);
        await CAPTURES.shoot(page, "drop-refused", win, theme, SIDEBAR, [
          LINK_TARGET_CUT,
          DRAG_PREVIEW_OVER_TARGET,
        ]);
        await page.keyboard.press("Escape");
        await page.mouse.up();
      });

      test("the path bar keeps the current folder readable at the minimum width (#8119)", async ({
        page,
      }) => {
        await openFiles(page, theme, DEEP_SHORT_LEAF);
        await sizeSidebarToMin(page);
        await settle(page);

        // A current folder that fits the bar is never cut: the drive and then
        // the "…" give way first, and nothing overlaps.
        const short = await measurePathBar(page);
        expect.soft(short.leafText).toBe("breadcrumb-leaf");
        expect.soft(short.leafWhole, "the current folder shows its whole name").toBe(true);
        expect.soft(short.overlaps, "no segments overlap").toEqual([]);
        expect.soft(short.outside, "every segment ends inside the bar").toEqual([]);
        // The bar shows this folder and carries no native title (#9874): the
        // full path is Copy path's shared tooltip.
        const bar = page.locator(id("file-browser-current-path"));
        await expect(bar).toHaveAttribute("data-path", DEEP_SHORT_LEAF);
        await expect(bar).not.toHaveAttribute("title");
        await page.locator(id("file-browser-path-copy")).hover();
        await expect(page.getByRole("tooltip")).toContainText(DEEP_SHORT_LEAF);
        await expect(page.locator(id("file-browser-crumb-breadcrumb-leaf"))).toHaveAttribute(
          "aria-current",
          "location"
        );
        await restPointer(page);
        await CAPTURES.shoot(page, "path-bar-min", win, theme, SIDEBAR, [LINK_TARGET_CUT]);

        // The folded ancestors stay keyboard reachable through the "…" menu.
        if (short.fold) {
          await page.locator(id("file-browser-crumb-overflow")).focus();
          await page.keyboard.press("Enter");
          const menu = page.locator(id("file-browser-crumb-menu"));
          await menu.waitFor();
          await expect(
            menu.locator(
              id("file-browser-crumb-menu-5-a-rather-long-folder-name-for-the-path-bar-check")
            )
          ).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(menu).toHaveCount(0);
        }

        // A current folder wider than the bar is cut in its middle, never
        // below the shared minimum, and still overlaps nothing.
        await openFiles(page, theme, DEEP_LONG_LEAF);
        await sizeSidebarToMin(page);
        await settle(page);
        const long = await measurePathBar(page);
        expect.soft(long.leafWhole).toBe(false);
        expect
          .soft(long.leafWidth, "a cut current folder keeps the shared minimum")
          .toBeGreaterThanOrEqual(MIN_TRUNCATED_CRUMB_WIDTH - 1);
        expect.soft(long.overlaps, "no segments overlap").toEqual([]);
        expect.soft(long.outside, "every segment ends inside the bar").toEqual([]);
      });

      test("inline rename and its Undo toast (#10186)", async ({ page }) => {
        await openFiles(page, theme);
        await openRowMenu(page, LISTING_NAMES.notes);
        await page.locator(id("file-menu-rename")).click();
        const field = page.locator(id("file-row-rename-input"));
        await expect(field).toBeFocused();
        await field.fill(LISTING_NAMES.report);
        await field.press("Enter");
        await expect(page.locator(id("inline-rename-error"))).toHaveText(
          `“${LISTING_NAMES.report}” already exists here.`
        );
        await expect(field).toHaveValue(LISTING_NAMES.report);
        await restPointer(page);
        // The row grows to hold the field and its error; the next row moves down (#10208).
        await expectRenameRowClear(page, "file-row-rename-input");
        await CAPTURES.shoot(page, "rename-clash", win, theme, SIDEBAR, [LINK_TARGET_CUT]);

        await field.fill("meeting-notes.md");
        await field.press("Enter");
        await expect(field).toHaveCount(0);
        const undo = page.locator(id("file-move-undo"));
        await expect(undo).toContainText("meeting-notes.md");
        await expect(page.locator(id("file-move-undo-undo"))).toBeVisible();
        await restPointer(page);
        await CAPTURES.shoot(page, "rename-undo", win, theme, id("file-move-undo"));
      });

      test("a dragged move offers Undo (#10186)", async ({ page }) => {
        // The target folder is empty, so the move meets no name clash.
        await openFiles(page, theme);
        await page.evaluate((dir) => {
          const scenario = window.__VISUAL_SCENARIO__ as { answersByPath?: object };
          scenario.answersByPath = { local_list_dir: { [dir]: [] } };
        }, `${LOCAL_DIR}/projects`);
        await holdDragOver(page, LISTING_NAMES.notes, "projects");
        await expect(page.locator(row("projects"))).toHaveAttribute("data-drop-highlight", "valid");
        await page.mouse.up();
        const undo = page.locator(id("file-move-undo"));
        await expect(undo).toContainText("projects");
        await expect(page.locator(id("file-move-undo-undo"))).toBeVisible();
        await restPointer(page);
        await CAPTURES.shoot(page, "move-undo", win, theme, id("file-move-undo"));
      });

      test("a local Delete offers Undo, or Show in Trash (#10186)", async ({ page }) => {
        const trashed = (restorable: boolean) => ({
          local_move_to_trash: {
            path: `${LOCAL_DIR}/${LISTING_NAMES.notes}`,
            trashPath: null,
            trashedAt: 1_790_000_000,
            restorable,
          },
        });
        for (const [restorable, state, testId] of [
          [true, "trash-undo", "file-trash-undo"],
          [false, "trash-show", "file-trash-show"],
        ] as const) {
          await openFiles(page, theme, undefined, trashed(restorable));
          await openRowMenu(page, LISTING_NAMES.notes);
          await page.locator(id("file-menu-delete")).click();
          const toast = page.locator(id(testId));
          await expect(toast).toContainText(`Moved “${LISTING_NAMES.notes}” to the`);
          await expect(
            page.locator(id(restorable ? `${testId}-undo` : `${testId}-link`))
          ).toBeVisible();
          await restPointer(page);
          await CAPTURES.shoot(page, state, win, theme, id(testId));
        }
      });

      test("a search that matches nothing (#10186)", async ({ page }) => {
        await openFiles(page, theme);
        await page.locator(id("file-browser-filter")).fill("quarterly-budget");
        await expect(page.locator(id("file-browser-no-results"))).toBeVisible();
        await expect(page.locator(id("file-browser-no-results-clear"))).toBeVisible();
        await restPointer(page);
        await CAPTURES.shoot(page, "search-no-match", win, theme, SIDEBAR);
      });

      test("Move to… on this computer (#10186)", async ({ page }) => {
        await openFiles(page, theme);
        await openRowMenu(page, LISTING_NAMES.notes);
        await page.locator(id("file-menu-move-to")).click();
        const dialog = page.locator(id("move-to-dialog"));
        await expect(dialog).toBeVisible();
        await expect(dialog.locator(id("move-to-browse"))).toBeVisible();
        await restPointer(page);
        await CAPTURES.shoot(page, "move-to-local", win, theme, id("move-to-dialog"));
      });

      test("inline rename in a transfer pane refuses a slash (#10186)", async ({ page }) => {
        await openTransferView(page, theme);
        await page
          .locator(id(`transfer-pane-remote-row-${LISTING_NAMES.notes}`))
          .click({ button: "right" });
        await page.locator(id("transfer-pane-remote-menu-rename")).click();
        const field = page.locator(id("transfer-pane-remote-rename-input"));
        await expect(field).toBeFocused();
        await field.fill("a/b.md");
        await field.press("Enter");
        await expect(page.locator(id("inline-rename-error"))).toHaveText(
          "A name cannot contain / or \\."
        );
        await restPointer(page);
        await expectRenameRowClear(page, "transfer-pane-remote-rename-input");
        await CAPTURES.shoot(page, "transfer-rename-invalid", win, theme, TRANSFER_VIEW);
      });

      test("transfer view with both panes listed", async ({ page }) => {
        await openTransferView(page, theme);
        await restPointer(page);
        await CAPTURES.shoot(page, "transfer-view", win, theme, TRANSFER_VIEW);
      });
    });
  }
}
