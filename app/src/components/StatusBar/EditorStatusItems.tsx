import { useMemo, useState } from "react";
import {
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  EmptyState,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  SearchInput,
  Tooltip,
} from "@/components/ui";
import { itemMatchesQuery } from "@/hooks/useListFilter";
import { useAppStore } from "@/store/appStore";
import type { EditorStatus } from "@/types/terminal";
import { StatusBarSlot } from "./StatusBarLayout";
import { noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";

const INDENT_SIZES = [1, 2, 4, 8] as const;

/** Props for {@link EditorStatusItems}. */
export interface EditorStatusItemsProps {
  editorStatus: EditorStatus;
}

/**
 * The file editor's items on the bar's right side: cursor position,
 * indentation, encoding, line endings and language, each its own slot so the
 * least needed collapse first (#6390).
 */
export function EditorStatusItems({ editorStatus }: EditorStatusItemsProps) {
  const editorActions = useAppStore((s) => s.editorActions);
  const indentLabel = editorStatus.insertSpaces
    ? `Spaces: ${editorStatus.tabSize}`
    : `Tab size: ${editorStatus.tabSize}`;

  return (
    <>
      <StatusBarSlot id="editor-position" priority={75} side="right" label="Cursor position">
        <span className="status-bar__item">
          Ln {editorStatus.line}, Col {editorStatus.column}
        </span>
      </StatusBarSlot>
      <StatusBarSlot id="editor-indent" priority={45} side="right" label="Indentation">
        <DropdownMenuRoot>
          <Tooltip content="Select indentation" side="top">
            <DropdownMenuTrigger asChild>
              <button
                className="status-bar__item status-bar__item--interactive"
                aria-label="Select indentation"
                data-testid="status-bar-tab-size"
              >
                {indentLabel}
              </button>
            </DropdownMenuTrigger>
          </Tooltip>
          <DropdownMenuContent side="top" align="start" sideOffset={4}>
            <MenuLabel>Indent using spaces</MenuLabel>
            {INDENT_SIZES.map((size) => (
              <MenuItem
                key={`spaces-${size}`}
                onSelect={() => editorActions?.setIndent(size, true)}
                data-testid={`indent-spaces-${size}`}
              >
                {size} {size === 1 ? "Space" : "Spaces"}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuLabel>Indent using tabs</MenuLabel>
            {INDENT_SIZES.map((size) => (
              <MenuItem
                key={`tabs-${size}`}
                onSelect={() => editorActions?.setIndent(size, false)}
                data-testid={`indent-tabs-${size}`}
              >
                Tab size: {size}
              </MenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenuRoot>
      </StatusBarSlot>
      <StatusBarSlot id="editor-encoding" priority={30} side="right" label="Encoding">
        <span className="status-bar__item">{editorStatus.encoding}</span>
      </StatusBarSlot>
      <StatusBarSlot id="editor-eol" priority={40} side="right" label="Line endings">
        <Tooltip content="Toggle line endings" side="top">
          <button
            className="status-bar__item status-bar__item--interactive"
            onClick={() => editorActions?.toggleEol()}
            aria-label="Toggle line endings"
            data-testid="status-bar-eol"
          >
            {editorStatus.eol}
          </button>
        </Tooltip>
      </StatusBarSlot>
      <StatusBarSlot id="editor-language" priority={60} side="right" label="Language">
        <LanguageSelector
          currentLanguage={editorStatus.language}
          languages={editorStatus.availableLanguages}
          onSelect={(id) => editorActions?.setLanguage(id)}
        />
      </StatusBarSlot>
    </>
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

/**
 * Language selector dropdown with search filtering.
 */
export function LanguageSelector({
  currentLanguage,
  languages,
  onSelect,
}: {
  currentLanguage: string;
  languages: { id: string; name: string }[];
  onSelect: (languageId: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);

  const displayName = languages.find((l) => l.id === currentLanguage)?.name ?? currentLanguage;

  const filtered = useMemo(() => filterLanguages(languages, search), [languages, search]);

  return (
    <DropdownMenuRoot
      open={open}
      onOpenChange={(isOpen) => {
        setOpen(isOpen);
        if (!isOpen) setSearch("");
      }}
    >
      <Tooltip content="Select language mode" side="top">
        <DropdownMenuTrigger asChild>
          <button
            className="status-bar__item status-bar__item--interactive"
            aria-label="Select language mode"
            data-testid="status-bar-language"
          >
            {displayName}
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent
        width="wide"
        side="top"
        align="end"
        sideOffset={4}
        onCloseAutoFocus={(e) => e.preventDefault()}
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
          {filtered.map((lang) => (
            <MenuItem
              key={lang.id}
              onSelect={() => onSelect(lang.id)}
              data-testid={`lang-${lang.id}`}
            >
              {lang.name}
              {lang.id !== lang.name.toLowerCase() && (
                <span className="lang-menu__item-id">{lang.id}</span>
              )}
            </MenuItem>
          ))}
          {filtered.length === 0 && (
            <EmptyState announce title={noResultsLabel("languages", search)} />
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
