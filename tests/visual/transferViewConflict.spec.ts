/**
 * #8039: the transfer view's name clash asks the file browser's shared
 * conflict question — Skip, Keep both, Copy and replace — and a long
 * destination path wraps at its joints inside the dialog instead of running
 * off its edge under a sideways scrollbar.
 *
 * A file is copied from the remote pane onto a local folder deep enough that
 * its path cannot fit on one line, at 1280x800 and 800x600, dark and light.
 * A folder copied onto a folder of the same name asks to merge into it, not
 * to replace it (#9132): every folder copy merges. It says how many files
 * inside have the same name, with the danger button only when some do
 * (#9154). A copy onto a server that can only write the file in place
 * says so before the user confirms (#9214), in the shared warning Callout, and
 * so does the multi-file question (#9741).
 *
 * The question names only the destination folder, with its full path once on
 * its own line under it, so at 800x600 the sentence stays short (#10185). A
 * copy onto an identical file (same size and date) says so, and a folder
 * merge shows no "Unknown" row for the incoming folder.
 *
 * Screenshots land in screens/transfer-view-conflict/ for human review.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "./visualTest";
import { parkPointer } from "./parkPointer";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const tid = (page: Page, id: string) => page.locator(`[data-testid="${id}"]`);

/** The local folder the copy lands in: too long for one dialog line. */
const DEEP =
  "/Users/visual/work/git/termiHubDev/dev6/termiHub/tests/system/artifacts/product-run/20261217T111746Z/shots/transfer";
const FILE = "report.txt";
/** A folder in both panes: copying it merges (#9132). */
const FOLDER = "projects";

function fileEntry(dir: string) {
  return {
    name: FILE,
    path: `${dir}/${FILE}`,
    isDirectory: false,
    size: 1_834,
    modified: "2026-12-17T11:17:46Z",
    permissions: "-rw-r--r--",
    writable: true,
  };
}

function folderEntry(dir: string) {
  return {
    name: FOLDER,
    path: `${dir}/${FOLDER}`,
    isDirectory: true,
    size: 0,
    modified: "2026-12-17T11:17:46Z",
    permissions: "drwxr-xr-x",
    writable: true,
  };
}

/** A file inside {@link FOLDER}, on whichever side `dir` names. */
function inner(dir: string, name: string) {
  return { ...fileEntry(`${dir}/${FOLDER}`), name, path: `${dir}/${FOLDER}/${name}` };
}

/**
 * The folder's contents on each side (#9154): `notes.md` is in both, so the
 * merge replaces one file; the remote `todo.txt` is new.
 */
const FOLDER_LISTINGS = {
  local_list_dir: { [`${DEEP}/${FOLDER}`]: [inner(DEEP, "notes.md")] },
  session_list_files: {
    [`/srv/app/${FOLDER}`]: [inner("/srv/app", "notes.md"), inner("/srv/app", "todo.txt")],
  },
};

/** The same, sharing no file name: the merge replaces nothing. */
const DISJOINT_LISTINGS = {
  local_list_dir: { [`${DEEP}/${FOLDER}`]: [inner(DEEP, "readme.md")] },
  session_list_files: { [`/srv/app/${FOLDER}`]: [inner("/srv/app", "todo.txt")] },
};

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  answersByPath: FOLDER_LISTINGS,
  answers: {
    local_list_dir: [folderEntry(DEEP), fileEntry(DEEP)],
    session_list_files: [folderEntry("/srv/app"), fileEntry("/srv/app")],
    session_supports_transfer_queue: true,
    session_keeps_raw_names: false,
  },
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await parkPointer(page);
  await settle(page);
  const file = join(SCREENS, "transfer-view-conflict", `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(name, { path: file, contentType: "image/png" });
}

/** Open the transfer view paired with an SSH session, its local pane on {@link DEEP}. */
async function openPaired(
  page: Page,
  theme: string,
  scenario: VisualScenario = SCENARIO
): Promise<void> {
  await page.addInitScript((sc) => {
    window.__VISUAL_SCENARIO__ = sc;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.evaluate(
    ([localPath]) => {
      const store = window.__visual.store as unknown as {
        getState(): {
          tabContent: Record<string, unknown>;
          openTransferViewTab(meta: {
            remoteTabId: string | null;
            localPath?: string;
            remotePath?: string;
          }): void;
        };
        setState(patch: Record<string, unknown>): void;
      };
      store.setState({
        tabContent: {
          ...store.getState().tabContent,
          "tab-ssh": {
            id: "tab-ssh",
            sessionId: "s1",
            title: "files.example.com",
            connectionType: "ssh",
            contentType: "terminal",
            config: { type: "ssh", config: { host: "files.example.com" } },
          },
        },
      });
      store
        .getState()
        .openTransferViewTab({ remoteTabId: "tab-ssh", localPath, remotePath: "/srv/app" });
    },
    [DEEP] as const
  );
  await tid(page, `transfer-pane-remote-row-${FILE}`).waitFor();
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 800, height: 600 },
]) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of ["dark", "light"] as const) {
    test(`a copy onto an existing name asks the shared question at ${size} (${theme})`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await openPaired(page, theme);
      await tid(page, `transfer-pane-remote-row-${FILE}`).click();
      await tid(page, "transfer-view-copy-to-local").click();

      const dialog = tid(page, "file-move-conflict-dialog");
      await expect(dialog).toContainText("Copy and replace?");
      await expect(dialog).toContainText(`“${FILE}” already exists in “transfer”`);
      await expect(tid(page, "file-move-conflict-cancel")).toHaveText("Skip");
      await expect(tid(page, "file-move-conflict-alternate")).toHaveText("Keep both");
      await expect(tid(page, "file-move-conflict-confirm")).toHaveText("Copy and replace");
      // The full path once, on its own line, cut in its middle (#10185).
      await expect(tid(page, "file-move-conflict-path")).toHaveText(DEEP);
      // Both copies have the same size and date: they are marked identical.
      await expect(tid(page, "file-conflict-identical")).toHaveText("Same size and date");
      // The sentence fits on two lines even for a deep path (#10185).
      const lines = await dialog.evaluate((root) => {
        // An inline span has one client rect per line it spans.
        const token = root.querySelector(".ui-wrap-token")!;
        return new Set(Array.from(token.getClientRects(), (r) => Math.round(r.top))).size;
      });
      expect(lines).toBeLessThanOrEqual(2);

      // Nothing in the dialog scrolls sideways, and the path wraps inside it.
      const overflow = await dialog.evaluate((root) => {
        const box = root.getBoundingClientRect();
        const sideways = [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))].filter(
          (el) =>
            el.scrollWidth > el.clientWidth + 1 &&
            getComputedStyle(el).overflowX !== "visible" &&
            // The path line is cut in its middle on purpose (#10185), with an ellipsis.
            !el.closest('[data-testid="file-move-conflict-path"]')
        );
        const wrap = root.querySelector(".ui-wrap-token")!.getBoundingClientRect();
        return {
          sideways: sideways.map((el) => el.className || el.tagName),
          pathInside: wrap.left >= box.left - 1 && wrap.right <= box.right + 1,
        };
      });
      expect(overflow.sideways).toEqual([]);
      expect(overflow.pathInside).toBe(true);
      await shot(page, testInfo, `conflict-${size}-${theme}`);
    });

    test(`a folder copy onto an existing folder asks to merge at ${size} (${theme})`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await openPaired(page, theme);
      await tid(page, `transfer-pane-remote-row-${FOLDER}`).click();
      await tid(page, "transfer-view-copy-to-local").click();

      const dialog = tid(page, "file-move-conflict-dialog");
      await expect(dialog).toContainText(`Merge into “${FOLDER}”?`);
      await expect(dialog).toContainText(
        "1 file with the same name will be replaced; other files there stay."
      );
      await expect(dialog).not.toContainText("Replace it");
      // The incoming folder has no size or date: no "New: Unknown" row (#10185).
      await expect(dialog).not.toContainText("Unknown");
      await expect(tid(page, "file-conflict-existing")).toBeVisible();
      await expect(tid(page, "file-conflict-incoming")).toHaveCount(0);
      await expect(tid(page, "file-move-conflict-cancel")).toHaveText("Skip");
      await expect(tid(page, "file-move-conflict-alternate")).toHaveText("Keep both");
      await expect(tid(page, "file-move-conflict-confirm")).toHaveText("Merge");
      await expect(tid(page, "file-move-conflict-confirm")).toHaveClass(/ui-btn--danger/);
      await shot(page, testInfo, `folder-merge-${size}-${theme}`);
    });

    test(`a copy the server can only write in place says so at ${size} (${theme})`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await openPaired(page, theme, {
        ...SCENARIO,
        answers: { ...SCENARIO.answers, session_upload_replace_preview: "inPlace" },
      });
      await tid(page, `transfer-pane-local-row-${FILE}`).click();
      await tid(page, "transfer-view-copy-to-remote").click();

      const dialog = tid(page, "file-move-conflict-dialog");
      await expect(dialog).toContainText("Copy and replace?");
      await expect(tid(page, "file-move-conflict-in-place")).toHaveText(
        `This server can't replace the file in one step. If the copy stops, \u201c${FILE}\u201d is left partly written.`
      );
      // The shared warning Callout (#9741), not plain amber text.
      await expect(tid(page, "file-move-conflict-in-place")).toHaveClass(/ui-callout--warning/);
      await expect(tid(page, "file-move-conflict-confirm")).toHaveText("Copy and replace");
      // The warning stays inside the dialog, wrapped, never cut off.
      const fits = await dialog.evaluate((root) => {
        const box = root.getBoundingClientRect();
        const note = root
          .querySelector('[data-testid="file-move-conflict-in-place"]')!
          .getBoundingClientRect();
        return note.left >= box.left - 1 && note.right <= box.right + 1;
      });
      expect(fits).toBe(true);
      await shot(page, testInfo, `in-place-${size}-${theme}`);
    });

    test(`a multi-file copy the server can only write in place says so at ${size} (${theme})`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await openPaired(page, theme, {
        ...SCENARIO,
        answers: { ...SCENARIO.answers, session_upload_replace_preview: "inPlace" },
      });
      // The folder and the file both exist on the remote: one batch question (#9741).
      await tid(page, `transfer-pane-local-row-${FOLDER}`).click();
      await tid(page, `transfer-pane-local-row-${FILE}`).click({ modifiers: ["Shift"] });
      await tid(page, "transfer-view-copy-to-remote").click();

      const dialog = tid(page, "file-move-conflict-dialog");
      await expect(dialog).toContainText("Some items already exist");
      const warning = tid(page, "file-move-conflict-in-place");
      await expect(warning).toHaveText(
        "This server can't replace files in one step. If the copy stops, the files it was replacing are left partly written."
      );
      await expect(warning).toHaveClass(/ui-callout--warning/);
      const fits = await dialog.evaluate((root) => {
        const box = root.getBoundingClientRect();
        const note = root
          .querySelector('[data-testid="file-move-conflict-in-place"]')!
          .getBoundingClientRect();
        const confirm = root
          .querySelector('[data-testid="file-move-conflict-confirm"]')!
          .getBoundingClientRect();
        return {
          inside: note.left >= box.left - 1 && note.right <= box.right + 1,
          confirmShown: confirm.bottom <= window.innerHeight + 1,
        };
      });
      expect(fits).toEqual({ inside: true, confirmShown: true });
      await shot(page, testInfo, `batch-in-place-${size}-${theme}`);
    });

    test(`a folder merge that replaces nothing is a plain Merge at ${size} (${theme})`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      await openPaired(page, theme, { ...SCENARIO, answersByPath: DISJOINT_LISTINGS });
      await tid(page, `transfer-pane-remote-row-${FOLDER}`).click();
      await tid(page, "transfer-view-copy-to-local").click();

      const dialog = tid(page, "file-move-conflict-dialog");
      await expect(dialog).toContainText(`Merge into “${FOLDER}”?`);
      await expect(dialog).toContainText(
        "No files inside have the same name, so nothing is replaced."
      );
      const confirm = tid(page, "file-move-conflict-confirm");
      await expect(confirm).toHaveText("Merge");
      await expect(confirm).toHaveClass(/ui-btn--primary/);
      await shot(page, testInfo, `folder-merge-nothing-replaced-${size}-${theme}`);
    });
  }
}
