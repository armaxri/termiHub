import { useState, useCallback, useMemo } from "react";
import { FileCode, Trash2 } from "lucide-react";
import { open } from "@/services/nativeDialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { registerCustomGrammars } from "@/utils/monacoCustomLanguages";
import type { CustomLanguageGrammar } from "@/types/connection";
import { Button, InlineStatus, Input, Tooltip, ListEmptyState, ListRow } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { quoteName } from "@/utils/joinWords";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
import { useSettingsSave } from "./settingsSave";
import { useSettingsSaveScope } from "./settingsSavedAck";

/** The setting this page saves, named in a failed save's toast (#9431). */
const GRAMMARS_SETTING = "Custom language grammars";
interface CustomGrammarsSettingsProps {
  visibleFields?: Set<string>;
}

/** Sanitize a raw string into a valid Monaco language ID. */
function toLanguageId(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9+\-_.]/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

/** Extract name and a suggested ID from a parsed TextMate grammar object. */
function extractGrammarMeta(obj: Record<string, unknown>): { name: string; suggestedId: string } {
  const rawName = typeof obj.name === "string" ? obj.name : "";
  const name = rawName || "Custom language";
  return { name, suggestedId: toLanguageId(rawName || "custom-language") };
}

interface ImportDraft {
  grammar: Record<string, unknown>;
  name: string;
  id: string;
  error: string | null;
}

/**
 * Settings panel for importing and managing custom TextMate grammar files.
 *
 * Supports `.tmLanguage.json` files (JSON-format TextMate grammars). The grammar
 * content is stored in `AppSettings.customLanguageGrammars` so it works without
 * the original file being present after import.
 */
export function CustomGrammarsSettings({ visibleFields }: CustomGrammarsSettingsProps) {
  const settings = useProjectedSettings();
  const saveSettings = useSettingsSave();
  const saveScope = useSettingsSaveScope();

  const [draft, setDraft] = useState<ImportDraft | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [registerError, setRegisterError] = useState<string | null>(null);

  const show = (field: string) => !visibleFields || visibleFields.has(field);

  const existing = useMemo(
    () => settings.customLanguageGrammars ?? [],
    [settings.customLanguageGrammars]
  );
  const existingIds = useMemo(() => new Set(existing.map((g) => g.id)), [existing]);

  const handleImport = useCallback(async () => {
    setImportError(null);
    let filePath: string | null = null;
    try {
      filePath = await open({
        multiple: false,
        title: "Import TextMate grammar",
        filters: [{ name: "TextMate grammar", extensions: ["json"] }],
      });
    } catch {
      return; // dialog cancelled
    }
    if (!filePath) return;

    let text: string;
    try {
      text = await readTextFile(filePath);
    } catch (e) {
      setImportError(`Could not read file: ${errorMessage(e)}`);
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      setImportError("File is not valid JSON. Only .tmLanguage.json (JSON format) is supported.");
      return;
    }

    if (typeof parsed.scopeName !== "string" || !parsed.scopeName) {
      setImportError(
        'File does not look like a TextMate grammar — missing required "scopeName" field.'
      );
      return;
    }

    const { name, suggestedId } = extractGrammarMeta(parsed);
    // Ensure the suggested ID does not collide with an existing one.
    let id = suggestedId;
    if (existingIds.has(id)) {
      let i = 2;
      while (existingIds.has(`${suggestedId}-${i}`)) i++;
      id = `${suggestedId}-${i}`;
    }

    setRegisterError(null);
    setDraft({ grammar: parsed, name, id, error: null });
  }, [existingIds]);

  const handleDraftConfirm = useCallback(async () => {
    if (!draft) return;

    const { id, name, grammar } = draft;

    if (!id.trim()) {
      setDraft((d) => d && { ...d, error: "Language ID is required." });
      return;
    }
    if (!/^[a-zA-Z0-9._\-+]+$/.test(id)) {
      setDraft(
        (d) =>
          d && {
            ...d,
            error: "ID may only contain letters, digits, dots, dashes, underscores, and +.",
          }
      );
      return;
    }
    if (existingIds.has(id)) {
      setDraft((d) => d && { ...d, error: `A grammar with ID ${quoteName(id)} already exists.` });
      return;
    }

    const entry: CustomLanguageGrammar = { id: id.trim(), name: name.trim() || id.trim(), grammar };
    setRegisterError(null);
    try {
      await registerCustomGrammars([entry]);
    } catch (err) {
      setRegisterError(errorMessage(err));
      return;
    }
    const updated = [...existing, entry];
    saveSettings((s) => ({ ...s, customLanguageGrammars: updated }), { setting: GRAMMARS_SETTING });
    setDraft(null);
  }, [draft, existing, existingIds, saveSettings]);

  const handleDraftCancel = useCallback(() => {
    setDraft(null);
    setRegisterError(null);
  }, []);

  const handleRemove = useCallback(
    (id: string) => {
      const updated = existing.filter((g) => g.id !== id);
      saveSettings(
        (s) => ({
          ...s,
          customLanguageGrammars: updated.length > 0 ? updated : undefined,
        }),
        { setting: GRAMMARS_SETTING }
      );
    },
    [existing, saveSettings]
  );

  return (
    <div
      {...saveScope.scopeProps}
      className="settings-panel__category"
      data-testid="custom-grammars-settings"
    >
      {show("customLanguageGrammars") && (
        <>
          <SettingsSectionHeading>
            Custom language grammars
            {saveScope.mark}
          </SettingsSectionHeading>

          <div
            {...settingAnchorProps(settingAnchor("customLanguageGrammars"))}
            className="settings-panel__section"
          >
            <div className="settings-panel__section-header">
              <SettingsSectionHeading>Imported grammars</SettingsSectionHeading>
              {!draft && (
                <div className="settings-panel__section-actions">
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<FileCode size={ICON_SIZE.sm} />}
                    onClick={() => void handleImport()}
                    data-testid="custom-grammar-import-btn"
                  >
                    Import grammar file
                  </Button>
                </div>
              )}
            </div>
            <p className="settings-panel__description">
              Import <code>.tmLanguage.json</code> files (JSON-format TextMate grammars) to add
              syntax highlighting for your own languages. The grammar content is stored in settings
              — the original file is not needed after import. Use the language ID in File Type
              Mappings to associate file extensions with the grammar.
            </p>

            {importError && (
              <InlineStatus
                kind="error"
                role="alert"
                message={importError}
                testId="custom-grammar-import-error"
              />
            )}

            {registerError && (
              <InlineStatus
                kind="error"
                role="alert"
                message={registerError}
                testId="custom-grammar-register-error"
              />
            )}

            {/* Draft confirmation form */}
            {draft && (
              <div className="settings-panel__section" data-testid="custom-grammar-draft">
                <p className="settings-panel__description">
                  Review and confirm the language ID and name before saving.
                </p>
                <div className="settings-panel__create-prompt">
                  <Input
                    className="settings-panel__create-input"
                    value={draft.id}
                    onChange={(e) =>
                      setDraft((d) => d && { ...d, id: e.target.value, error: null })
                    }
                    placeholder="Language ID (e.g. my-lang)"
                    data-testid="custom-grammar-id-input"
                  />
                  <Input
                    className="settings-panel__create-input"
                    value={draft.name}
                    onChange={(e) =>
                      setDraft((d) => d && { ...d, name: e.target.value, error: null })
                    }
                    placeholder="Display name"
                    data-testid="custom-grammar-name-input"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleDraftCancel}
                    data-testid="custom-grammar-cancel-btn"
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void handleDraftConfirm()}
                    disabled={!draft.id.trim()}
                    data-testid="custom-grammar-confirm-btn"
                  >
                    Save
                  </Button>
                </div>
                {draft.error && (
                  <InlineStatus
                    kind="error"
                    role="alert"
                    message={draft.error}
                    testId="custom-grammar-draft-error"
                  />
                )}
              </div>
            )}

            {existing.length === 0 && !draft ? (
              <ListEmptyState
                title="No custom grammars yet"
                hint="Use Import grammar file to highlight a language termiHub does not know."
                data-testid="custom-grammars-empty"
              />
            ) : (
              <ul className="settings-panel__file-list">
                {existing.map((g) => (
                  <ListRow key={g.id}>
                    <span className="settings-panel__file-path" style={{ fontFamily: "monospace" }}>
                      {g.id}
                    </span>
                    <span
                      className="settings-panel__file-path settings-panel__file-path--secondary"
                      style={{ fontFamily: "monospace" }}
                    >
                      {g.name}
                    </span>
                    <Tooltip content={`Remove grammar ${quoteName(g.name)}`}>
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        icon={<Trash2 size={ICON_SIZE.sm} />}
                        onClick={() => handleRemove(g.id)}
                        aria-label={`Remove grammar ${quoteName(g.name)}`}
                        data-testid={`custom-grammar-remove-${g.id}`}
                      />
                    </Tooltip>
                  </ListRow>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
