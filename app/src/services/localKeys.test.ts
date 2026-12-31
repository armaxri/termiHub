import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  LOCAL_KEY_CONTEXTS,
  formatLocalKeys,
  localKeyAriaTokens,
  localKeyContext,
  localKeyKeys,
  localKeyShortcut,
  localKeysMarkdownRows,
  type LocalKeyContextId,
} from "./localKeys";
import { treeRowKeyShortcuts } from "@/utils/treeRowKeys";
import { SERVICE_ROW_SHORTCUTS } from "@/utils/serviceModel";
import { stepKeyShortcuts } from "@/components/AutomationEditor/stepKeys";
import { findOptionAriaKeyShortcut, type FindOption } from "@/utils/findKey";
import { reorderKeyShortcuts } from "@/hooks/useListReorder";

const SRC = resolve(__dirname, "..");
const DOCS = resolve(SRC, "..", "..", "docs", "keyboard-shortcuts.md");

/**
 * Which widget each file's `aria-keyshortcuts` belong to. A new file that
 * declares keys must be added here — with its keys in `localKeys.ts` (#6597).
 */
const FILE_CONTEXTS: Record<string, LocalKeyContextId[]> = {
  "components/AutomationSidebar/AutomationFolderRow.tsx": ["treeRow"],
  // An automation row is the connection tree's row (#8097).
  "components/AutomationSidebar/AutomationRow.tsx": ["treeRow"],
  // An automation step's handle (#9306).
  "components/AutomationEditor/StepRow.tsx": ["automationStep"],
  // A jump host hop card moves with the shared list reorder keys (#9447);
  // it offers none of the row's other keys.
  "components/ConnectionEditor/JumpHostSection.tsx": ["listRow"],
  "components/Sidebar/AgentNode/AgentConnectionItem.tsx": ["treeRow"],
  "components/Sidebar/AgentNode/AgentFolderNode.tsx": ["treeRow"],
  "components/Sidebar/AgentNode/AgentHeader.tsx": ["treeRow"],
  "components/Sidebar/ConnectionList.tsx": ["treeRow"],
  "components/LogViewer/LogViewer.tsx": ["logViewer"],
  "components/Sidebar/FileBrowser.tsx": ["fileList"],
  // The one file list passes each surface's keys through (#7911).
  "components/FileList/FileListRow.tsx": ["fileList", "transferList"],
  "components/Sidebar/FavoriteRow.tsx": ["treeRow"],
  "components/ServiceListItem/ServiceListItem.tsx": ["serviceRow"],
  "components/ServicesSidebar/ServiceFolderNode.tsx": ["treeRow"],
  // The folder row Services and Monitors share (#9935).
  "components/Sidebar/ListFolderNode.tsx": ["treeRow"],
  "components/WorkspaceSidebar/WorkspaceFolderNode.tsx": ["treeRow"],
  "components/Terminal/Tab.tsx": ["tab"],
  "components/Terminal/StripTab.tsx": ["tab"],
  "components/Terminal/TabGroupChips.tsx": ["tabGroupChip"],
  "components/Settings/SettingsSearch.tsx": ["settings"],
  // Leftover saved secrets list its rows like the connection tree (#9321).
  "components/Settings/SavedConnectionSecretsSettings.tsx": ["treeRow"],
  "components/ui/SidebarSearch.tsx": ["sidebarSearch"],
  // A palette Recent row names its menu and Delete keys (#9780).
  "components/CommandPalette/PaletteOption.tsx": ["palette"],
  "components/Terminal/TerminalSearchBar.tsx": ["terminalSearch"],
  "components/TransferView/TransferView.tsx": ["transferList"],
  "components/TransferView/TransferPane.tsx": ["transferList"],
  "components/TransferView/TransferCopyButton.tsx": ["transferList"],
  "components/WorkspaceEditor/WorkspaceEditor.tsx": ["workspaceGroupTab"],
  // A layout designer tab's handle moves with the shared list reorder keys (#9947).
  "components/WorkspaceEditor/LayoutTabRow.tsx": ["listRow"],
  // The one drag handle (#9961) names the shared list reorder keys unless its
  // row passes its own (checked where the row passes them as `ariaKeyShortcuts=`).
  "components/ui/DragHandle.tsx": ["listRow"],
};

/**
 * Computed `aria-keyshortcuts` expressions, and every value each can take.
 * An expression with string literals is checked by its literals instead.
 */
const DYNAMIC_VALUES: Record<string, () => string[]> = {
  "treeRowKeyShortcuts({ rename: true, delete: true })": () => [
    treeRowKeyShortcuts({ rename: true, delete: true }),
  ],
  "treeRowKeyShortcuts({ delete: true })": () => [treeRowKeyShortcuts({ delete: true })],
  // A palette Recent row (#9780); any other palette row declares none.
  "menu ? treeRowKeyShortcuts({ delete: true }) : undefined": () => [
    treeRowKeyShortcuts({ delete: true }),
  ],
  shortcuts: () => Object.values(SERVICE_ROW_SHORTCUTS),
  "stepKeyShortcuts()": () => [stepKeyShortcuts(true), stepKeyShortcuts(false)],
  "findOptionAriaKeyShortcut(option, mac)": () =>
    (["caseSensitive", "wholeWord", "regex"] as FindOption[]).flatMap((option) => [
      findOptionAriaKeyShortcut(option, false),
      findOptionAriaKeyShortcut(option, true),
    ]),
  "reorderKeyShortcuts()": () => [reorderKeyShortcuts(true), reorderKeyShortcuts(false)],
  "ariaKeyShortcuts ?? reorderKeyShortcuts()": () => [
    reorderKeyShortcuts(true),
    reorderKeyShortcuts(false),
  ],
  // Checked where each surface passes its keys in as `ariaKeyShortcuts=`.
  ariaKeyShortcuts: () => [],
};

interface Declaration {
  file: string;
  /** The attribute's source: `"F2 Delete"` or `{expression}`. */
  source: string;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name) ? [path] : [];
  });
}

/** The value source after `aria-keyshortcuts=`: a quoted string or a balanced `{…}`. */
function attributeSource(text: string, start: number): string {
  if (text[start] === '"') return text.slice(start, text.indexOf('"', start + 1) + 1);
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  throw new Error(`Unbalanced aria-keyshortcuts value at ${start}`);
}

function declarations(): Declaration[] {
  return sourceFiles(SRC).flatMap((path) => {
    const text = readFileSync(path, "utf8");
    const file = relative(SRC, path).split("\\").join("/");
    const found: Declaration[] = [];
    // The one file list's rows take their keys as a prop (#7911).
    const attr = /(?:aria-keyshortcuts|ariaKeyShortcuts)=/g;
    for (let m = attr.exec(text); m; m = attr.exec(text)) {
      found.push({ file, source: attributeSource(text, m.index + m[0].length) });
    }
    return found;
  });
}

/** Every value a declaration can announce. */
function declaredValues({ source }: Declaration): string[] {
  if (source.startsWith('"')) return [source.slice(1, -1)];
  const expression = source.slice(1, -1).trim();
  const literals = [...expression.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  if (literals.length > 0) return literals;
  const dynamic = DYNAMIC_VALUES[expression];
  if (!dynamic) throw new Error(`Add "${expression}" to DYNAMIC_VALUES with its possible values`);
  return dynamic();
}

/** Collapse markdown table padding so prettier's column widths do not matter. */
function normalizeMarkdown(text: string): string {
  return text
    .replace(/[ \t]*\|[ \t]*/g, "|")
    .replace(/[ \t]+/g, " ")
    .trim();
}

describe("local keys table (#6597)", () => {
  it("gives every context and key a unique id and at least one key", () => {
    const contextIds = LOCAL_KEY_CONTEXTS.map((c) => c.id);
    expect(new Set(contextIds).size).toBe(contextIds.length);
    for (const context of LOCAL_KEY_CONTEXTS) {
      const keyIds = context.keys.map((k) => k.id);
      expect(new Set(keyIds).size, context.id).toBe(keyIds.length);
      for (const key of context.keys) expect(key.keys.length, key.id).toBeGreaterThan(0);
    }
  });

  it("shows Mod as Cmd on macOS and Ctrl elsewhere, naming shared modifiers once", () => {
    const keys = ["Mod+Shift+ArrowLeft", "Mod+Shift+ArrowRight"];
    expect(formatLocalKeys(keys, true)).toEqual(["Shift+Cmd+← / →"]);
    expect(formatLocalKeys(keys, false)).toEqual(["Ctrl+Shift+← / →"]);
    expect(formatLocalKeys(["Shift+F10", "ContextMenu"], false)).toEqual(["Shift+F10", "Menu key"]);
    expect(formatLocalKeys(["Delete", "Backspace"], true)).toEqual(["Delete", "Backspace"]);
  });

  it("lists the tab, Services row, tree row and palette keys the issue names", () => {
    const keysOf = (id: LocalKeyContextId) => localKeyAriaTokens(localKeyContext(id));
    expect([...keysOf("tab")]).toEqual(expect.arrayContaining(["Delete", "Backspace", "Home"]));
    expect([...keysOf("tabGroupChip")]).toContain("Delete");
    expect([...keysOf("serviceRow")]).toEqual(expect.arrayContaining(["Space", "Enter", "Delete"]));
    expect([...keysOf("treeRow")]).toEqual(expect.arrayContaining(["Shift+F10", "F2"]));
    expect([...keysOf("palette")]).toEqual(expect.arrayContaining(["Backspace", "Escape"]));
  });

  it("has an entry for every key the code declares in aria-keyshortcuts", () => {
    const found = declarations();
    expect(found.length).toBeGreaterThan(10);
    for (const declaration of found) {
      const contexts = FILE_CONTEXTS[declaration.file];
      expect(contexts, `map ${declaration.file} to its widget in FILE_CONTEXTS`).toBeDefined();
      const allowed = new Set(
        contexts.flatMap((id) => [...localKeyAriaTokens(localKeyContext(id))])
      );
      for (const value of declaredValues(declaration)) {
        for (const token of value.split(/\s+/).filter(Boolean)) {
          expect(allowed.has(token), `${declaration.file}: "${token}" is not in ${contexts}`).toBe(
            true
          );
        }
      }
    }
  });

  it("matches docs/keyboard-shortcuts.md, section by section", () => {
    const docs = readFileSync(DOCS, "utf8");
    for (const context of LOCAL_KEY_CONTEXTS) {
      const heading = `## ${context.docsSection}\n`;
      const start = docs.indexOf(heading);
      expect(start, `docs section "${context.docsSection}"`).toBeGreaterThanOrEqual(0);
      const next = docs.indexOf("\n## ", start + heading.length);
      const section = normalizeMarkdown(docs.slice(start, next === -1 ? undefined : next));
      for (const row of localKeysMarkdownRows(context)) {
        expect(section, `${context.id} row in "${context.docsSection}"`).toContain(
          normalizeMarkdown(row)
        );
      }
    }
  });
});

describe("keys that differ on macOS (#8590)", () => {
  const focus = localKeyContext("notifications").keys.find((k) => k.id === "focus")!;

  it("uses a key's macOS keys on macOS only", () => {
    expect(localKeyKeys(focus, true)).toEqual(["Mod+Alt+T"]);
    expect(localKeyKeys(focus, false)).toEqual(["Ctrl+Shift+F8"]);
    expect(formatLocalKeys(localKeyKeys(focus, true), true)).toEqual(["Option+Cmd+T"]);
  });

  it("names the macOS keys after the others in the docs row", () => {
    expect(localKeysMarkdownRows(localKeyContext("notifications"))[0]).toBe(
      "| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F8</kbd> (macOS: <kbd>Option</kbd>+<kbd>Cmd</kbd>+<kbd>T</kbd>) | " +
        `${focus.action} |`
    );
  });
});

describe("widget keys name and order modifiers as macOS does (#9144)", () => {
  it("writes Option and the menu bar's order on macOS, the table's order elsewhere", () => {
    expect(
      formatLocalKeys(["Mod+Alt+Backspace", "Alt+Enter", "Mod+Shift+ArrowLeft"], true)
    ).toEqual(["Option+Cmd+Backspace", "Option+Enter", "Shift+Cmd+←"]);
    expect(
      formatLocalKeys(["Mod+Alt+Backspace", "Alt+Enter", "Mod+Shift+ArrowLeft"], false)
    ).toEqual(["Ctrl+Alt+Backspace", "Alt+Enter", "Ctrl+Shift+←"]);
  });
});

describe("localKeyShortcut (#7173)", () => {
  it("formats a widget key for the menu, per platform", () => {
    expect(localKeyShortcut("treeRow", "rename", 0, false)).toBe("F2");
    expect(localKeyShortcut("treeRow", "delete", 0, true)).toBe("Delete");
    expect(localKeyShortcut("treeRow", "activate", 0, false)).toBe("Enter");
    expect(localKeyShortcut("tab", "reorder", 0, true)).toBe("Shift+Cmd+←");
    expect(localKeyShortcut("tab", "reorder", 1, false)).toBe("Ctrl+Shift+→");
  });

  it("throws on a key the table does not list", () => {
    expect(() => localKeyShortcut("treeRow", "nope")).toThrow(/treeRow\.nope/);
    expect(() => localKeyShortcut("tab", "reorder", 5)).toThrow();
  });
});
