/**
 * The file editor's commands as app actions (#8666): listed in the palette
 * while an editor tab is active, rebindable, matched by the focused editor
 * before Monaco, and documented from the binding table.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  activeEditorTarget,
  editorKeysMarkdownRows,
  handleEditorShortcut,
  registerEditorCommandTarget,
  runOnActiveEditor,
  type EditorCommandTarget,
} from "./editorCommands";
import { buildCommands } from "./commands";
import {
  DEFAULT_BINDINGS,
  checkConflict,
  clearOverrides,
  formatComboForDisplay,
  isAppShortcut,
  setOverride,
} from "./keybindings";
import { useAppStore } from "@/store/appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import type { KeyCombo } from "@/types/keybindings";
import type { TabContentType } from "@/types/terminal";

const DOCS = resolve(__dirname, "..", "..", "..", "docs");

/** Add a tab of `contentType` and make it the active tab. */
function addActiveTab(contentType: TabContentType): string {
  const id = useAppStore.getState().addTab("Tab", "local", undefined, { contentType });
  const panel = getAllLeaves(layoutState().rootPanel).find((p) => p.tabs.some((t) => t.id === id))!;
  useAppStore.getState().setActivePanel(panel.id);
  useAppStore.getState().setActiveTab(id, panel.id);
  return id;
}

/** A fake editor target whose element is in the document. */
function fakeTarget(tabId: string, superseded = false) {
  const node = document.createElement("div");
  node.className = "monaco-editor";
  const input = document.createElement("textarea");
  node.appendChild(input);
  document.body.appendChild(node);
  const target = {
    tabId,
    getDomNode: () => node,
    isSuperseded: () => superseded,
    runMonacoCommand: vi.fn(),
    save: vi.fn(),
    revert: vi.fn(),
    revertUnavailableReason: vi.fn((): string | null => null),
  } satisfies EditorCommandTarget;
  return { target, node, input };
}

/** Press `combo` on `element`; returns whether the key was consumed. */
function press(element: Element, combo: KeyCombo, code?: string): boolean {
  const event = new KeyboardEvent("keydown", {
    key: combo.key,
    code,
    ctrlKey: !!combo.ctrl,
    shiftKey: !!combo.shift,
    altKey: !!combo.alt,
    metaKey: !!combo.meta,
    bubbles: true,
    cancelable: true,
  });
  element.dispatchEvent(event);
  return event.defaultPrevented;
}

const unregister: Array<() => void> = [];
/** Register a target for the test; unregistered after each test. */
function register(target: EditorCommandTarget): void {
  unregister.push(registerEditorCommandTarget(target));
}

/** The capture listener useKeyboardShortcuts installs, reduced to this module. */
const capture = (e: KeyboardEvent) => void handleEditorShortcut(e);

beforeEach(() => {
  useAppStore.setState({ ...useAppStore.getInitialState() });
  clearOverrides();
  window.addEventListener("keydown", capture, { capture: true });
});

afterEach(() => {
  window.removeEventListener("keydown", capture, { capture: true });
  unregister.splice(0).forEach((fn) => fn());
  document.body.innerHTML = "";
  clearOverrides();
});

describe("editor commands in the command palette (#8666)", () => {
  const EDITOR_IDS = [
    "editor-save",
    "editor-find",
    "editor-replace",
    "editor-go-to-line",
    "editor-revert",
  ];

  it("lists Save, Find, Replace and Go to line while an editor tab is active", () => {
    const tabId = addActiveTab("editor");
    register(fakeTarget(tabId).target);
    const commands = buildCommands().filter((c) => EDITOR_IDS.includes(c.id));
    expect(commands.map((c) => [c.id, c.label, c.accelerator, c.available])).toEqual([
      ["editor-save", "Save file", "Ctrl+S", true],
      ["editor-find", "Find in file", "Ctrl+F", true],
      ["editor-replace", "Replace in file", "Ctrl+H", true],
      ["editor-go-to-line", "Go to line…", "Ctrl+G", true],
      ["editor-revert", "Revert to saved", null, true],
    ]);
  });

  it("offers Revert to saved only while the editor can revert, and says why not (#9233)", () => {
    const tabId = addActiveTab("editor");
    const { target } = fakeTarget(tabId);
    register(target);
    target.revertUnavailableReason.mockReturnValue("No unsaved changes");
    const off = buildCommands().find((c) => c.id === "editor-revert")!;
    expect([off.available, off.unavailableReason]).toEqual([false, "No unsaved changes"]);
    runOnActiveEditor("editor-revert");
    expect(target.revert).not.toHaveBeenCalled();

    target.revertUnavailableReason.mockReturnValue(null);
    const on = buildCommands().find((c) => c.id === "editor-revert")!;
    expect([on.available, on.unavailableReason]).toEqual([true, undefined]);
    on.run();
    expect(target.revert).toHaveBeenCalledTimes(1);
  });

  it("leaves them out while a terminal is active", () => {
    addActiveTab("terminal");
    expect(buildCommands().filter((c) => EDITOR_IDS.includes(c.id))).toEqual([]);
  });

  it("runs the palette entry on the active editor, through Monaco's command", () => {
    const tabId = addActiveTab("editor");
    const { target } = fakeTarget(tabId);
    register(target);
    buildCommands()
      .find((c) => c.id === "editor-replace")!
      .run();
    expect(target.runMonacoCommand).toHaveBeenCalledWith("editor.action.startFindReplaceAction");
    runOnActiveEditor("editor-go-to-line");
    expect(target.runMonacoCommand).toHaveBeenCalledWith("editor.action.gotoLine");
    runOnActiveEditor("editor-save");
    expect(target.save).toHaveBeenCalledTimes(1);
  });

  it("runs on the zoomed copy of a zoomed editor tab", () => {
    const tabId = addActiveTab("editor");
    const dormant = fakeTarget(tabId, true).target;
    const zoomed = fakeTarget(tabId, false).target;
    register(dormant);
    register(zoomed);
    expect(activeEditorTarget()).toBe(zoomed);
  });
});

describe("editor keys (#8666)", () => {
  it("saves on the default key pressed in the editor, before Monaco sees it", () => {
    const tabId = addActiveTab("editor");
    const { target, input } = fakeTarget(tabId);
    register(target);
    const monacoListener = vi.fn();
    input.addEventListener("keydown", monacoListener);
    expect(press(input, { key: "s", ctrl: true }, "KeyS")).toBe(true);
    expect(target.save).toHaveBeenCalledTimes(1);
    expect(monacoListener).not.toHaveBeenCalled();
  });

  it("saves on a rebound key, and the old key no longer saves", () => {
    const tabId = addActiveTab("editor");
    const { target, input } = fakeTarget(tabId);
    register(target);
    setOverride("editor-save", { key: "s", ctrl: true, alt: true });
    expect(press(input, { key: "s", ctrl: true }, "KeyS")).toBe(false);
    expect(target.save).not.toHaveBeenCalled();
    expect(press(input, { key: "s", ctrl: true, alt: true }, "KeyS")).toBe(true);
    expect(target.save).toHaveBeenCalledTimes(1);
  });

  it("opens Find and Go to line through Monaco's commands", () => {
    const tabId = addActiveTab("editor");
    const { target, input } = fakeTarget(tabId);
    register(target);
    press(input, { key: "f", ctrl: true }, "KeyF");
    press(input, { key: "g", ctrl: true }, "KeyG");
    expect(target.runMonacoCommand.mock.calls).toEqual([
      ["actions.find"],
      ["editor.action.gotoLine"],
    ]);
  });

  it("leaves the keys alone outside an editor: a terminal keeps Ctrl+S", () => {
    const tabId = addActiveTab("editor");
    const { target } = fakeTarget(tabId);
    register(target);
    const elsewhere = document.createElement("textarea");
    document.body.appendChild(elsewhere);
    expect(press(elsewhere, { key: "s", ctrl: true }, "KeyS")).toBe(false);
    expect(target.save).not.toHaveBeenCalled();
    // Not an app shortcut for a terminal's key router either.
    const ctrlS = new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true });
    expect(isAppShortcut(ctrlS)).toBe(false);
  });

  it("needs a modifier on every default (the terminal keeps program keys)", () => {
    for (const binding of DEFAULT_BINDINGS.filter((b) => b.scope === "editor")) {
      // Revert to saved ships unbound (#9233); a key it gets needs a modifier.
      for (const combo of [binding.macDefault, binding.winLinuxDefault] as (KeyCombo | null)[]) {
        if (!combo) continue;
        expect(combo.ctrl || combo.meta || combo.alt, binding.action).toBe(true);
      }
    }
  });

  it("lets a file editor key share a terminal's key, but not a global one", () => {
    // Find in file and Find in terminal never see each other's key presses.
    expect(checkConflict({ key: "F", ctrl: true, shift: true }, "editor-find")).toBeNull();
    // Split right fires everywhere, so it does conflict.
    expect(checkConflict({ key: "\\", alt: true, shift: true }, "editor-find")).toBe("split-right");
  });
});

describe("editor keys in the docs (#8666)", () => {
  /** Collapse markdown table padding so prettier's column widths do not matter. */
  const normalize = (text: string) =>
    text
      .replace(/[ \t]*\|[ \t]*/g, "|")
      .replace(/[ \t]+/g, " ")
      .trim();

  it("lists every editor key in docs/keyboard-shortcuts.md, from the binding table", () => {
    const docs = readFileSync(resolve(DOCS, "keyboard-shortcuts.md"), "utf8");
    const heading = "## File editor keys\n";
    const start = docs.indexOf(heading);
    expect(start).toBeGreaterThanOrEqual(0);
    const next = docs.indexOf("\n## ", start + heading.length);
    const section = normalize(docs.slice(start, next === -1 ? undefined : next));
    for (const row of editorKeysMarkdownRows()) {
      expect(section).toContain(normalize(row));
    }
  });

  it("gives the real macOS and Windows/Linux keys in the user guide", () => {
    const guide = readFileSync(resolve(DOCS, "user-guide.md"), "utf8");
    const start = guide.indexOf("## Built-in Editor");
    const section = guide.slice(start, guide.indexOf("\n## ", start + 1));
    // Revert to saved ships unbound (#9233): the guide names it, with no key.
    const bound = DEFAULT_BINDINGS.filter((b) => b.scope === "editor" && b.macDefault !== null);
    expect(section).toContain("**Revert to saved**");
    for (const binding of bound) {
      expect(section).toContain(formatComboForDisplay(binding.macDefault as KeyCombo, true));
      expect(section).toContain(formatComboForDisplay(binding.winLinuxDefault as KeyCombo, false));
    }
    expect(section).not.toContain("Ctrl+F / Ctrl+H");
  });
});
