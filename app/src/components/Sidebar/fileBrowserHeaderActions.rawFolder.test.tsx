/**
 * The file browser header inside a folder whose own or an ancestor's name is
 * not valid UTF-8 (#7852): the current folder is a raw address, so the
 * actions that hand its path on as text (Copy path, cd the terminal here,
 * the file manager, VS Code) are disabled, and the header says why.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@/hooks/useElementWidth", () => ({
  useElementWidth: () => [() => {}, null],
}));

import { TooltipProvider } from "@/components/ui";
import { openFileBrowserMoreMenu } from "@/test/fileBrowserMenu";
import { tf } from "@/i18n/catalog";
import { encodeBytes, rawAddress } from "@/utils/rawPath";
import { currentFolderTextPathUnavailable } from "@/utils/undecodableName";
import { FileBrowserActions } from "./FileBrowserActions";
import { FileBrowserPathBar } from "./FileBrowserPathBar";
import { buildFileBrowserActions, type FileBrowserActionsInput } from "./fileBrowserHeaderActions";

/** `/tmp/bad\xff/sub`: a folder below one whose name is not valid UTF-8. */
const RAW_FOLDER = rawAddress(
  encodeBytes(new Uint8Array([...new TextEncoder().encode("/tmp/bad"), 0xff, 0x2f, 0x73]))
);
/** The reason names the folder to rename (#7868). */
const REASON = tf("files.undecodableName.explanation.currentFolder.above", { folder: "bad\uFFFD" });

/** The actions that hand the current folder's path on as text. */
const TEXT_PATH_ACTIONS = [
  "file-browser-copy-path",
  "file-browser-cd-here",
  "file-browser-open-in-explorer",
  "file-browser-open-folder-vscode",
];

let container: HTMLDivElement;
let root: Root;

function input(overrides: Partial<FileBrowserActionsInput> = {}): FileBrowserActionsInput {
  const noop = () => {};
  return {
    mode: "local",
    currentPath: "/home/user",
    isLoading: false,
    reducedMotion: false,
    hasCwd: true,
    canCd: true,
    showHiddenFiles: false,
    vscodeAvailable: true,
    fileManagerLabel: "Reveal in Finder",
    pasteTooltip: null,
    bookmarksMenu: null,
    backTarget: null,
    forwardTarget: null,
    onBack: noop,
    onForward: noop,
    onNavigateUp: noop,
    onNavigateToCwd: noop,
    onCdHere: noop,
    onRefresh: noop,
    onOpenTransferView: noop,
    onToggleHidden: noop,
    onOpenInFileManager: noop,
    onOpenInVscode: noop,
    onUpload: noop,
    onUploadFolder: noop,
    onPaste: noop,
    onNewFile: noop,
    onNewFolder: noop,
    onCopyPath: noop,
    sort: { key: "name", dir: "asc" },
    sortInMenu: false,
    onSort: noop,
    ...overrides,
  };
}

/** Render the header as FileBrowser wires it for `currentPath`. */
function renderHeader(currentPath: string, overrides: Partial<FileBrowserActionsInput> = {}) {
  const note = currentFolderTextPathUnavailable(currentPath);
  act(() => {
    root.render(
      <TooltipProvider>
        <FileBrowserActions
          actions={buildFileBrowserActions(
            input({ currentPath, textPathUnavailable: note, ...overrides })
          )}
          folder={currentPath}
          note={note}
        />
      </TooltipProvider>
    );
  });
}

function el(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("currentFolderTextPathUnavailable (#7852)", () => {
  it("gives the reason for a raw address only", () => {
    expect(currentFolderTextPathUnavailable(RAW_FOLDER)).toBe(REASON);
    expect(currentFolderTextPathUnavailable("/home/user")).toBeNull();
    expect(currentFolderTextPathUnavailable("C:/Users")).toBeNull();
  });
});

describe("file browser header in a folder that is not valid UTF-8 (#7852)", () => {
  it("disables the actions that hand the folder's path on as text", () => {
    const actions = buildFileBrowserActions(
      input({ currentPath: RAW_FOLDER, textPathUnavailable: REASON })
    );
    for (const id of TEXT_PATH_ACTIONS) {
      expect(actions.find((a) => a.testId === id)?.disabled, id).toBe(true);
    }
    // What works on the raw address stays available.
    for (const id of ["file-browser-refresh", "file-browser-new", "file-browser-go-to-cwd"]) {
      expect(actions.find((a) => a.testId === id)?.disabled ?? false, id).toBe(false);
    }
  });

  it("keeps them enabled in a folder whose path is valid text", () => {
    const actions = buildFileBrowserActions(input({ textPathUnavailable: null }));
    for (const id of TEXT_PATH_ACTIONS) {
      expect(actions.find((a) => a.testId === id)?.disabled ?? false, id).toBe(false);
    }
  });

  it("cannot start them from the menu, and the menu says why", async () => {
    const handlers = {
      onCopyPath: vi.fn(),
      onCdHere: vi.fn(),
      onOpenInFileManager: vi.fn(),
      onOpenInVscode: vi.fn(),
    };
    renderHeader(RAW_FOLDER, handlers);
    await openFileBrowserMoreMenu();
    const note = el("file-browser-more-menu-note")!;
    expect(note.textContent).toBe(REASON);
    expect(note.getAttribute("role") ?? "").not.toMatch(/^menuitem/);
    for (const id of TEXT_PATH_ACTIONS) {
      const entry = el(id)!;
      expect(entry.hasAttribute("data-disabled"), id).toBe(true);
      await act(async () => entry.click());
    }
    for (const fn of Object.values(handlers)) expect(fn).not.toHaveBeenCalled();
  });

  it("shows no note in a folder whose path is valid text", async () => {
    renderHeader("/home/user");
    await openFileBrowserMoreMenu();
    expect(el("file-browser-more-menu-note")).toBeNull();
    expect(el("file-browser-copy-path")!.hasAttribute("data-disabled")).toBe(false);
  });
});

describe("path bar Copy path in a folder that is not valid UTF-8 (#7852)", () => {
  function renderBar(copyPathUnavailable: string | null, onCopyPath = vi.fn()) {
    act(() => {
      root.render(
        <TooltipProvider>
          <FileBrowserPathBar
            currentPath={RAW_FOLDER}
            onNavigate={vi.fn()}
            onCopyPath={onCopyPath}
            copyPathUnavailable={copyPathUnavailable}
          />
        </TooltipProvider>
      );
    });
    return onCopyPath;
  }

  it("is unavailable, does nothing, and keeps a reason to show", () => {
    const onCopyPath = renderBar(REASON);
    const copy = el("file-browser-path-copy")!;
    // aria-disabled, not disabled: it stays hoverable and focusable, so its
    // tooltip can say why.
    expect(copy.getAttribute("aria-disabled")).toBe("true");
    expect(copy.hasAttribute("disabled")).toBe(false);
    act(() => copy.click());
    expect(onCopyPath).not.toHaveBeenCalled();
  });

  it("copies as before when the path is valid text", () => {
    const onCopyPath = renderBar(null);
    const copy = el("file-browser-path-copy")!;
    expect(copy.hasAttribute("aria-disabled")).toBe(false);
    act(() => copy.click());
    expect(onCopyPath).toHaveBeenCalledTimes(1);
  });
});
