import React, { useState } from "react";
import {
  ClipboardPaste,
  History,
  Copy,
  ListOrdered,
  Replace,
  Save,
  Scissors,
  Search,
  TextSelect,
} from "lucide-react";
import "@/utils/monacoEnvironment";
import type * as monaco from "monaco-editor";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  MenuAfterCloseContext,
  MenuItem,
  MenuSeparator,
  toast,
  useMenuAfterClose,
  useModalPortalContainer,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { getActionAccelerator, modKeyAccelerator } from "@/services/keybindings";
import { actionLabel } from "@/services/actionLabel";
import {
  runEditorCommand,
  type EditorCommandAction,
  type EditorCommandTarget,
} from "@/services/editorCommands";
import { reportCopySelectionFailure } from "@/components/SplitView/TerminalContextMenu";
import {
  copyEditorSelection,
  cutEditorSelection,
  editorSelectionText,
  pasteIntoEditor,
  selectAllInEditor,
} from "./editorClipboard";

/** Props for {@link EditorContextMenu}. */
export interface EditorContextMenuProps {
  /** The mounted Monaco editor, or `null` before it mounts. */
  getEditor: () => monaco.editor.IStandaloneCodeEditor | null;
  /** The editor's command target (Save, Find, …), or `null` before it mounts. */
  getTarget: () => EditorCommandTarget | null;
  /** Class of the element wrapping the editor. */
  className: string;
  /** The Monaco editor. */
  children: React.ReactNode;
}

/** The toast for a paste that could not read the clipboard. */
function reportPasteFailure(err: unknown): void {
  toast.failure({ title: "Couldn't paste", reason: err });
}

/**
 * The right-click menu of the file editor (#8666), in place of Monaco's own:
 * Cut / Copy (with a selection), Paste, Select all, then Find…, Replace…, Go
 * to line…, Save and Revert to saved (#9233, off without unsaved edits). The app's menu, the same as the terminal's, so every
 * surface has one look, and Monaco's "Command Palette" item is gone with it.
 * Each row shows its current key and follows a rebinding.
 */
export function EditorContextMenu({
  getEditor,
  getTarget,
  className,
  children,
}: EditorContextMenuProps) {
  // Every action runs once the menu has closed, so the focus it gives the
  // editor (or Find's field) is not taken back by the menu.
  const afterClose = useMenuAfterClose();
  // Inside the zoom overlay the menu portals into the dialog (#1868).
  const portalContainer = useModalPortalContainer();
  const [hasSelection, setHasSelection] = useState(false);
  const [revertOffReason, setRevertOffReason] = useState<string | null>(null);

  const withEditor = (action: (editor: monaco.editor.IStandaloneCodeEditor) => void) => () => {
    afterClose.defer(() => {
      const editor = getEditor();
      if (editor) action(editor);
    });
  };
  const command = (action: EditorCommandAction) => () => {
    afterClose.defer(() => {
      const target = getTarget();
      if (target) runEditorCommand(action, target);
    });
  };

  return (
    <MenuAfterCloseContext.Provider value={afterClose}>
      <ContextMenuRoot
        onOpenChange={(open) => {
          if (!open) return;
          const editor = getEditor();
          setHasSelection(!!editor && editorSelectionText(editor) !== "");
          setRevertOffReason(getTarget()?.revertUnavailableReason() ?? null);
        }}
      >
        <ContextMenuTrigger asChild>
          <div className={className} data-testid="file-editor-context-trigger">
            {children}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent
          container={portalContainer}
          onCloseAutoFocus={afterClose.onCloseAutoFocus}
        >
          {hasSelection && (
            <>
              <MenuItem
                icon={<Scissors size={ICON_SIZE.sm} />}
                shortcut={modKeyAccelerator("X")}
                onSelect={withEditor((e) => {
                  cutEditorSelection(e, writeText).catch(reportCopySelectionFailure);
                })}
                data-testid="editor-context-cut"
              >
                Cut
              </MenuItem>
              <MenuItem
                icon={<Copy size={ICON_SIZE.sm} />}
                shortcut={modKeyAccelerator("C")}
                onSelect={withEditor((e) => {
                  copyEditorSelection(e, writeText).catch(reportCopySelectionFailure);
                })}
                data-testid="editor-context-copy"
              >
                Copy
              </MenuItem>
            </>
          )}
          <MenuItem
            icon={<ClipboardPaste size={ICON_SIZE.sm} />}
            shortcut={modKeyAccelerator("V")}
            onSelect={withEditor((e) => {
              pasteIntoEditor(e, readText).catch(reportPasteFailure);
            })}
            data-testid="editor-context-paste"
          >
            Paste
          </MenuItem>
          <MenuItem
            icon={<TextSelect size={ICON_SIZE.sm} />}
            shortcut={modKeyAccelerator("A")}
            onSelect={withEditor(selectAllInEditor)}
            data-testid="editor-context-select-all"
          >
            Select all
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon={<Search size={ICON_SIZE.sm} />}
            shortcut={getActionAccelerator("editor-find")}
            onSelect={command("editor-find")}
            data-testid="editor-context-find"
          >
            {actionLabel("editor-find")}
          </MenuItem>
          <MenuItem
            icon={<Replace size={ICON_SIZE.sm} />}
            shortcut={getActionAccelerator("editor-replace")}
            onSelect={command("editor-replace")}
            data-testid="editor-context-replace"
          >
            {actionLabel("editor-replace")}
          </MenuItem>
          <MenuItem
            icon={<ListOrdered size={ICON_SIZE.sm} />}
            shortcut={getActionAccelerator("editor-go-to-line")}
            onSelect={command("editor-go-to-line")}
            data-testid="editor-context-go-to-line"
          >
            {actionLabel("editor-go-to-line")}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon={<Save size={ICON_SIZE.sm} />}
            shortcut={getActionAccelerator("editor-save")}
            onSelect={command("editor-save")}
            data-testid="editor-context-save"
          >
            {actionLabel("editor-save")}
          </MenuItem>
          <MenuItem
            icon={<History size={ICON_SIZE.sm} />}
            shortcut={getActionAccelerator("editor-revert")}
            disabled={revertOffReason !== null}
            description={revertOffReason ?? undefined}
            onSelect={command("editor-revert")}
            data-testid="editor-context-revert"
          >
            {actionLabel("editor-revert")}
          </MenuItem>
        </ContextMenuContent>
      </ContextMenuRoot>
    </MenuAfterCloseContext.Provider>
  );
}
