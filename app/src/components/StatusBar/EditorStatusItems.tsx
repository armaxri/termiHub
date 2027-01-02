import { useMemo, useState } from "react";
import {
  EmptyState,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTick,
  SearchInput,
  toast,
  Tooltip,
} from "@/components/ui";
import { itemMatchesQuery } from "@/hooks/useListFilter";
import { runOnActiveEditor } from "@/services/editorCommands";
import { withActionAccelerator } from "@/services/keybindings";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { EditorStatus } from "@/types/terminal";
import { utf8CopyNote } from "@/utils/fileTextProbe";
import { fileExtension } from "@/utils/languageMapping";
import { StatusBarSlot } from "./StatusBarLayout";
import { StatusBarMenu } from "./StatusBarMenu";
import { noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";

const INDENT_SIZES = [1, 2, 4, 8] as const;

/**
 * How the indentation reads, on the bar and on its menu rows alike (#8718):
 * "Spaces: 4" or "Tab size: 4", so the bar's value is a row's words.
 */
export function indentLabel(size: number, insertSpaces: boolean): string {
  return insertSpaces ? `Spaces: ${size}` : `Tab size: ${size}`;
}

/** The indentation menu's radio value: `spaces-4` or `tabs-4`. */
function indentValue(size: number, insertSpaces: boolean): string {
  return `${insertSpaces ? "spaces" : "tabs"}-${size}`;
}

/** Where the per-extension language mappings live, as the menus name it. */
const FILE_TYPE_SETTINGS = "Settings ▸ Editor ▸ File type mappings";

/** Props for {@link EditorStatusItems}. */
export interface EditorStatusItemsProps {
  editorStatus: EditorStatus;
}

/**
 * The file editor's items on the bar's right side: cursor position,
 * indentation, encoding, line endings and language, each its own slot so the
 * least needed collapse first (#6390). Every item but the position is the one
 * {@link StatusBarMenu} (#8667): it shows the current value and opens a menu
 * with that value ticked. The position opens Go to line (#8718).
 */
export function EditorStatusItems({ editorStatus }: EditorStatusItemsProps) {
  const editorActions = useAppStore((s) => s.editorActions);
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  const mappings = useProjectedSettings().fileLanguageMappings;
  const editable = editorStatus.encodingEditable !== false;
  const pattern = editorStatus.fileName ? alwaysOpenPattern(editorStatus.fileName) : undefined;

  const alwaysOpen = (key: string, languageId: string, languageName: string) => {
    updateSettingsWith((s) => ({
      ...s,
      fileLanguageMappings: { ...(s.fileLanguageMappings ?? {}), [key]: languageId },
    }));
    // toast-policy: explains-outcome — the mapping only changes files opened later
    toast.success(`${patternLabel(key)} now open as ${languageName}.`);
  };

  return (
    <>
      <StatusBarSlot id="editor-position" priority={75} side="right" label="Cursor position">
        <CursorPositionItem line={editorStatus.line} column={editorStatus.column} />
      </StatusBarSlot>
      <StatusBarSlot id="editor-indent" priority={45} side="right" label="Indentation">
        <IndentationMenu
          tabSize={editorStatus.tabSize}
          insertSpaces={editorStatus.insertSpaces}
          onSelect={(size, spaces) => editorActions?.setIndent(size, spaces)}
        />
      </StatusBarSlot>
      <StatusBarSlot id="editor-encoding" priority={30} side="right" label="Encoding">
        <EncodingMenu
          encoding={editorStatus.encoding}
          editable={editable}
          // Only a scratch buffer reports no file name (#8667).
          scratch={editorStatus.fileName === undefined}
          onSaveCopy={editorActions?.saveCopy}
        />
      </StatusBarSlot>
      <StatusBarSlot id="editor-eol" priority={40} side="right" label="Line endings">
        <LineEndingMenu
          eol={editorStatus.eol}
          mixed={editorStatus.mixedEol === true}
          editable={editable}
          onSelect={(eol) => editorActions?.setEol?.(eol)}
        />
      </StatusBarSlot>
      <StatusBarSlot id="editor-language" priority={60} side="right" label="Language">
        <LanguageSelector
          currentLanguage={editorStatus.language}
          languages={editorStatus.availableLanguages}
          onSelect={(id) => editorActions?.setLanguage(id)}
          alwaysOpen={
            pattern
              ? {
                  pattern,
                  mappedLanguage: mappings?.[pattern],
                  onSelect: (id, name) => alwaysOpen(pattern, id, name),
                }
              : undefined
          }
        />
      </StatusBarSlot>
    </>
  );
}

/** Props for {@link CursorPositionItem}. */
export interface CursorPositionItemProps {
  line: number;
  column: number;
}

/**
 * The cursor position (#8718): "Ln 12, Col 5", a bar button that opens Go to
 * line through the editor's one Go to line action (#8666), the same the
 * palette, the context menu and the key run.
 */
export function CursorPositionItem({ line, column }: CursorPositionItemProps) {
  return (
    <Tooltip content={withActionAccelerator("Go to line", "editor-go-to-line")} side="top">
      <button
        className="status-bar__item status-bar__item--interactive"
        data-testid="status-bar-position"
        onClick={() => runOnActiveEditor("editor-go-to-line")}
      >
        Ln {line}, Col {column}
      </button>
    </Tooltip>
  );
}

/** Props for {@link IndentationMenu}. */
export interface IndentationMenuProps {
  tabSize: number;
  insertSpaces: boolean;
  onSelect: (size: number, insertSpaces: boolean) => void;
}

/**
 * The indentation item (#8718): the one {@link StatusBarMenu} with the current
 * indentation ticked, as encoding, line endings and language do. The bar and
 * the rows say it in the same words ({@link indentLabel}).
 */
export function IndentationMenu({ tabSize, insertSpaces, onSelect }: IndentationMenuProps) {
  const current = indentValue(tabSize, insertSpaces);
  const choices = (spaces: boolean) =>
    INDENT_SIZES.map((size) => (
      <MenuRadioItem
        key={indentValue(size, spaces)}
        value={indentValue(size, spaces)}
        icon={<MenuTick />}
        data-testid={spaces ? `indent-spaces-${size}` : `indent-tabs-${size}`}
      >
        {indentLabel(size, spaces)}
      </MenuRadioItem>
    ));
  return (
    <StatusBarMenu
      value={indentLabel(tabSize, insertSpaces)}
      label="Select indentation"
      testId="status-bar-tab-size"
    >
      <MenuRadioGroup
        value={current}
        onValueChange={(value) => {
          if (value === current) return;
          const match = /^(spaces|tabs)-(\d+)$/.exec(value);
          if (match) onSelect(Number(match[2]), match[1] === "spaces");
        }}
      >
        <MenuLabel>Indent using spaces</MenuLabel>
        {choices(true)}
        <MenuSeparator />
        <MenuLabel>Indent using tabs</MenuLabel>
        {choices(false)}
      </MenuRadioGroup>
    </StatusBarMenu>
  );
}

/**
 * The settings key "Always open … as" writes for a file (#8667): its extension
 * (`.conf`), or its whole name when it has none (`Makefile`). Undefined when the
 * key would not pass the File type mappings form's pattern check.
 */
export function alwaysOpenPattern(fileName: string): string | undefined {
  const key = fileExtension(fileName) ?? fileName;
  return /^[a-zA-Z0-9._\-+]+$/.test(key) ? key : undefined;
}

/** How the menus name a mapping key: `*.conf files` or `Files named Makefile`. */
function patternLabel(key: string): string {
  return key.startsWith(".") ? `*${key} files` : `Files named ${key}`;
}

/** Props for {@link EncodingMenu}. */
export interface EncodingMenuProps {
  /** The encoding the file was read as (#8661). */
  encoding: string;
  /** Whether a save keeps it byte for byte (false: the file is read-only). */
  editable: boolean;
  /** An unsaved scratch buffer: no file to read an encoding from; saving writes UTF-8. */
  scratch?: boolean;
  /** Open Save a copy (#10305); absent while no editor can write one. */
  onSaveCopy?: () => void;
}

/**
 * The encoding item (#8667): the detected encoding, ticked, and what a save
 * does with it. The probe reads the encoding from the file's bytes, and text
 * that is not UTF-8 opens read-only (#8661), so the one way to keep edits to it
 * is a UTF-8 copy: the menu offers "Save a UTF-8 copy…", the same Save a copy
 * the toolbar and the banner open (#10305). A scratch buffer has no file to
 * read from, so it just says a save writes UTF-8.
 */
export function EncodingMenu({
  encoding,
  editable,
  scratch = false,
  onSaveCopy,
}: EncodingMenuProps) {
  const description = scratch
    ? "Saving writes UTF-8."
    : editable
      ? "Saving writes this encoding back."
      : "Read-only: saving is off.";
  return (
    <StatusBarMenu
      value={encoding}
      label="Show encoding"
      tooltip={
        scratch
          ? `Encoding: ${encoding}. Saving writes UTF-8.`
          : editable
            ? `Encoding: ${encoding}. Saving keeps it.`
            : `Encoding: ${encoding}. The file is read-only, so saving can't change its bytes.`
      }
      testId="status-bar-encoding"
    >
      <MenuLabel>{scratch ? "Encoding" : "Encoding, read from the file"}</MenuLabel>
      <MenuRadioGroup value={encoding}>
        <MenuRadioItem
          value={encoding}
          icon={<MenuTick />}
          description={description}
          data-testid="encoding-current"
        >
          {encoding}
        </MenuRadioItem>
      </MenuRadioGroup>
      {!editable && onSaveCopy && (
        <>
          <MenuSeparator />
          <MenuItem
            description={utf8CopyNote(encoding)}
            onSelect={onSaveCopy}
            data-testid="encoding-save-utf8"
          >
            Save a UTF-8 copy…
          </MenuItem>
        </>
      )}
    </StatusBarMenu>
  );
}

/** Props for {@link LineEndingMenu}. */
export interface LineEndingMenuProps {
  /** What a save writes: the buffer's line ending. */
  eol: "LF" | "CRLF";
  /** The file still mixes LF and CRLF (nothing converted or edited yet). */
  mixed: boolean;
  /** Whether the file can change at all (false: read-only encoding). */
  editable: boolean;
  onSelect: (eol: "LF" | "CRLF") => void;
}

const EOL_NAMES = { LF: "LF (Unix/macOS)", CRLF: "CRLF (Windows)" } as const;

/** What the line-ending item's tooltip says a save does. */
function lineEndingSummary(eol: "LF" | "CRLF", mixed: boolean, editable: boolean): string {
  if (!editable) return `Line endings: ${eol}. The file is read-only.`;
  if (mixed) {
    return `This file mixes LF and CRLF. Saving keeps them until you edit; then it writes ${eol}.`;
  }
  return `Line endings: saving writes ${eol}.`;
}

/**
 * The line-ending item (#8667): a menu of LF and CRLF with the current one
 * ticked, saying what a save writes. A file that mixes both shows "Mixed" and
 * offers to convert every line to one of them. Choosing changes the buffer, so
 * the tab turns dirty; a read-only file shows both choices disabled.
 */
export function LineEndingMenu({ eol, mixed, editable, onSelect }: LineEndingMenuProps) {
  const reason = editable ? null : "Read-only file: its line endings can't change.";
  return (
    <StatusBarMenu
      value={mixed ? "Mixed" : eol}
      label="Select line endings"
      tooltip={lineEndingSummary(eol, mixed, editable)}
      testId="status-bar-eol"
    >
      <MenuLabel>
        {mixed ? "Mixed LF and CRLF: convert every line to" : `Saving writes ${eol}`}
      </MenuLabel>
      <MenuRadioGroup
        value={mixed ? "" : eol}
        onValueChange={(value) => {
          if (value !== "LF" && value !== "CRLF") return;
          if (!mixed && value === eol) return;
          onSelect(value);
        }}
      >
        <MenuRadioItem
          value="LF"
          icon={<MenuTick />}
          disabledReason={reason}
          description={reason ?? undefined}
          data-testid="eol-lf"
        >
          {mixed ? `Convert to ${EOL_NAMES.LF}` : EOL_NAMES.LF}
        </MenuRadioItem>
        <MenuRadioItem
          value="CRLF"
          icon={<MenuTick />}
          disabledReason={reason}
          description={reason ?? undefined}
          data-testid="eol-crlf"
        >
          {mixed ? `Convert to ${EOL_NAMES.CRLF}` : EOL_NAMES.CRLF}
        </MenuRadioItem>
      </MenuRadioGroup>
    </StatusBarMenu>
  );
}

/**
 * Languages whose name or id matches the search text (case- and
 * diacritic-insensitive substring, through the shared {@link itemMatchesQuery},
 * #4582). An empty search keeps every language.
 */
export function filterLanguages<L extends { id: string; name: string }>(
  languages: L[],
  search: string
): L[] {
  const q = search.trim();
  if (!q) return languages;
  return languages.filter((l) => itemMatchesQuery(l, languageFields, q));
}

function languageFields(l: { id: string; name: string }): ReadonlyArray<string> {
  return [l.name, l.id];
}

/** The "Always open … as" row of {@link LanguageSelector} (#8667). */
export interface AlwaysOpenOption {
  /** The mapping key: an extension (`.conf`) or a whole file name. */
  pattern: string;
  /** The language the key already maps to in the settings, if any. */
  mappedLanguage?: string;
  onSelect: (languageId: string, languageName: string) => void;
}

/** Props for {@link LanguageSelector}. */
export interface LanguageSelectorProps {
  currentLanguage: string;
  languages: { id: string; name: string }[];
  onSelect: (languageId: string) => void;
  /** Offer "Always open *.ext as <language>"; absent for a scratch buffer. */
  alwaysOpen?: AlwaysOpenOption;
}

/**
 * Language selector dropdown with search filtering. The current language is
 * ticked, and a footer row keeps it for every file of this type (#8667).
 */
export function LanguageSelector({
  currentLanguage,
  languages,
  onSelect,
  alwaysOpen,
}: LanguageSelectorProps) {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);

  const displayName = languages.find((l) => l.id === currentLanguage)?.name ?? currentLanguage;

  const filtered = useMemo(() => filterLanguages(languages, search), [languages, search]);
  const alreadyMapped = alwaysOpen?.mappedLanguage === currentLanguage;
  const alreadyMappedReason = alreadyMapped ? `Already set in ${FILE_TYPE_SETTINGS}.` : null;

  return (
    <StatusBarMenu
      value={displayName}
      label="Select language mode"
      testId="status-bar-language"
      align="end"
      width="wide"
      open={open}
      onOpenChange={(isOpen) => {
        setOpen(isOpen);
        if (!isOpen) setSearch("");
      }}
      keepFocusOnClose
    >
      <div className="lang-menu__search-wrapper">
        <SearchInput
          size="sm"
          placeholder={searchPlaceholder("languages")}
          aria-label={searchPlaceholder("languages")}
          value={search}
          onValueChange={setSearch}
          onKeyDown={(e) => e.stopPropagation()}
          autoFocus
          data-testid="lang-menu-search"
          clearLabel="Clear language search"
        />
      </div>
      <div className="lang-menu__list">
        <MenuRadioGroup value={currentLanguage} onValueChange={onSelect}>
          {filtered.map((lang) => (
            <MenuRadioItem
              key={lang.id}
              value={lang.id}
              icon={<MenuTick />}
              data-testid={`lang-${lang.id}`}
            >
              {lang.name}
              {lang.id !== lang.name.toLowerCase() && (
                <span className="lang-menu__item-id">{lang.id}</span>
              )}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        {filtered.length === 0 && (
          <EmptyState announce title={noResultsLabel("languages", search)} />
        )}
      </div>
      {alwaysOpen && (
        <>
          <MenuSeparator />
          <MenuItem
            disabledReason={alreadyMappedReason}
            description={alreadyMappedReason ?? undefined}
            onSelect={() => alwaysOpen.onSelect(currentLanguage, displayName)}
            data-testid="lang-always-open"
          >
            {alwaysOpen.pattern.startsWith(".")
              ? `Always open *${alwaysOpen.pattern} as ${displayName}`
              : `Always open ${alwaysOpen.pattern} as ${displayName}`}
          </MenuItem>
        </>
      )}
    </StatusBarMenu>
  );
}
