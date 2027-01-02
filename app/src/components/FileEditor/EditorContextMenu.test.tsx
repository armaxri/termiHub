/**
 * The file editor's right-click menu (#8666): the app's menu in place of
 * Monaco's, with no second command palette, running the same commands as the
 * keys and the palette.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type * as monaco from "monaco-editor";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { clearOverrides } from "@/services/keybindings";
import type { EditorCommandTarget } from "@/services/editorCommands";
import { flushAsync } from "@/test/flushAsync";
import { EditorContextMenu } from "./EditorContextMenu";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

/** A fake Monaco editor holding `text`, with `selected` selected. */
function fakeEditor(text: string, selected: string) {
  const selection = { isEmpty: () => selected === "" };
  return {
    getModel: () => ({
      getValueInRange: () => selected,
      getEOL: () => "\n",
      getFullModelRange: () => ({ all: text }),
    }),
    getSelections: () => [selection],
    executeEdits: vi.fn(),
    pushUndoStop: vi.fn(),
    setSelection: vi.fn(),
    focus: vi.fn(),
  };
}

function target() {
  return {
    tabId: "t1",
    getDomNode: () => null,
    isSuperseded: () => false,
    runMonacoCommand: vi.fn(),
    save: vi.fn(),
    revert: vi.fn(),
    revertUnavailableReason: vi.fn((): string | null => null),
  } satisfies EditorCommandTarget;
}

function render(editor: ReturnType<typeof fakeEditor>, commands: EditorCommandTarget) {
  act(() =>
    root.render(
      <EditorContextMenu
        className="editor"
        getEditor={() => editor as unknown as monaco.editor.IStandaloneCodeEditor}
        getTarget={() => commands}
      >
        <div data-testid="monaco">editor</div>
      </EditorContextMenu>
    )
  );
}

function openMenu() {
  act(() => {
    q("monaco")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })
    );
  });
}

/** Choose a menu row; the action runs once the menu has closed. */
async function choose(testId: string) {
  act(() => q(testId)!.click());
  // The menu closes (and hands its action over) on a later task.
  // The menu closes, and hands its action over, a few tasks later.
  for (let i = 0; i < 20 && q(testId) !== null; i++) await flushAsync();
  await flushAsync();
}

beforeEach(() => {
  vi.clearAllMocks();
  clearOverrides();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("EditorContextMenu (#8666)", () => {
  it("lists the editor's commands with their keys, and no command palette", () => {
    render(fakeEditor("abc", "b"), target());
    openMenu();
    for (const id of [
      "editor-context-cut",
      "editor-context-copy",
      "editor-context-paste",
      "editor-context-select-all",
      "editor-context-find",
      "editor-context-replace",
      "editor-context-go-to-line",
      "editor-context-save",
    ]) {
      expect(q(id), id).not.toBeNull();
    }
    expect(q("editor-context-find")!.textContent).toContain("Ctrl+F");
    expect(q("editor-context-replace")!.textContent).toContain("Ctrl+H");
    expect(document.body.textContent).not.toMatch(/Command Palette/i);
  });

  it("offers Cut and Copy only with a selection", () => {
    render(fakeEditor("abc", ""), target());
    openMenu();
    expect(q("editor-context-copy")).toBeNull();
    expect(q("editor-context-cut")).toBeNull();
    expect(q("editor-context-paste")).not.toBeNull();
  });

  it("names each row as the palette and Settings ▸ Keyboard do (#8743)", () => {
    render(fakeEditor("abc", ""), target());
    openMenu();
    expect(q("editor-context-find")!.textContent).toContain("Find in file");
    expect(q("editor-context-replace")!.textContent).toContain("Replace in file");
    expect(q("editor-context-go-to-line")!.textContent).toContain("Go to line…");
    expect(q("editor-context-save")!.textContent).toContain("Save");
    expect(q("editor-context-save")!.textContent).not.toContain("Save file");
  });

  it("runs Find and Save through the editor's commands", async () => {
    const commands = target();
    render(fakeEditor("abc", ""), commands);
    openMenu();
    await choose("editor-context-find");
    expect(commands.runMonacoCommand).toHaveBeenCalledWith("actions.find");
    openMenu();
    await choose("editor-context-save");
    expect(commands.save).toHaveBeenCalledTimes(1);
  });

  it("offers Revert to saved only with unsaved edits, and says why not (#9233)", async () => {
    const commands = target();
    commands.revertUnavailableReason.mockReturnValue("No unsaved changes");
    render(fakeEditor("abc", ""), commands);
    openMenu();
    const off = q("editor-context-revert")!;
    expect(off.textContent).toContain("Revert to saved");
    expect(off.textContent).toContain("No unsaved changes");
    expect(off.getAttribute("aria-disabled")).toBe("true");
    act(() => off.click());
    await flushAsync();
    expect(commands.revert).not.toHaveBeenCalled();
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    for (let i = 0; i < 20 && q("editor-context-revert") !== null; i++) await flushAsync();

    commands.revertUnavailableReason.mockReturnValue(null);
    openMenu();
    expect(q("editor-context-revert")!.getAttribute("aria-disabled")).toBeNull();
    await choose("editor-context-revert");
    expect(commands.revert).toHaveBeenCalledTimes(1);
  });

  it("copies the selection and pastes through the app's clipboard", async () => {
    const editor = fakeEditor("abc", "b");
    render(editor, target());
    openMenu();
    await choose("editor-context-copy");
    expect(writeText).toHaveBeenCalledWith("b");
    vi.mocked(readText).mockResolvedValueOnce("pasted");
    openMenu();
    await choose("editor-context-paste");
    expect(editor.executeEdits).toHaveBeenCalledWith("termihub-paste", [
      expect.objectContaining({ text: "pasted" }),
    ]);
  });
});
