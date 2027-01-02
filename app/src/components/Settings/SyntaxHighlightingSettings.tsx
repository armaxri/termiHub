import { registeredDefaultState } from "./settingDefaultRules";
import { useState } from "react";
import { ChevronDown, ChevronUp, Pencil, Plus, Trash2 } from "lucide-react";
import { AppSettings } from "@/types/connection";
import type { HighlightRule, SyntaxHighlightingConfig } from "@/types/syntaxHighlighting";
import { Button, Checkbox, Toggle, ListEmptyState, ListRow } from "@/components/ui";
import { BUILTIN_RULES, getThemedRuleColor } from "@/services/syntaxHighlightingRules";
import {
  DEFAULT_HIGHLIGHTING_ENABLED,
  defaultHighlightingConfig,
} from "@/services/syntaxHighlightingConfig";
import { normalizeHexColor } from "@/services/syntaxHighlighting";
import {
  addCustomRule,
  moveCustomRule,
  removeCustomRule,
  updateCustomRule,
} from "@/services/customHighlightRules";
import { CustomRuleEditor } from "./CustomRuleEditor";
import { SettingsField } from "./SettingsField";
import type { SettingsUpdate } from "./GeneralSettings";
import "./SyntaxHighlightingSettings.css";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { settingAnchor } from "./settingsAnchors";
/**
 * Short, representative sample text per built-in rule id. Rendered in the rule's
 * own color so the user can preview what each rule recolors without opening a
 * terminal. Keyed by the stable rule id from {@link BUILTIN_RULES}.
 */
const RULE_EXAMPLES: Record<string, string> = {
  "error-keywords": "ERROR: connection refused",
  "warning-keywords": "WARNING: deprecated flag",
  "success-keywords": "build SUCCESS",
  urls: "https://example.com/path",
  "file-paths": "/var/log/syslog",
  "ip-addresses": "192.168.1.42",
  numbers: "count = 1024",
  "quoted-strings": '"hello world"',
  "email-addresses": "user@example.com",
  "mac-addresses": "01:23:45:67:89:ab",
  "dates-times": "2026-07-19T12:00:00",
  uuids: "550e8400-e29b-41d4-a716-446655440000",
  "hex-values": "0xdeadbeef",
};

/** Which custom rule the inline editor is open for, if any. */
type EditorState = { mode: "new" } | { mode: "edit"; id: string } | null;

interface SyntaxHighlightingSettingsProps {
  settings: AppSettings;
  onChange: (update: SettingsUpdate) => void;
  visibleFields?: Set<string>;
}

/**
 * Global settings section for terminal output syntax highlighting.
 *
 * Exposes the master on/off switch, per-rule enable/disable of the shipped
 * built-in rules (see `services/syntaxHighlightingRules.ts`), and full
 * management (add / edit / delete / reorder) of user-defined custom rules via
 * the inline {@link CustomRuleEditor}. Reads and writes the global
 * {@link AppSettings.syntaxHighlighting} config through the same `onChange` the
 * rest of the Settings panel uses, so edits flow through the store's debounced
 * auto-save and live terminals pick them up.
 *
 * Custom patterns are validated for regex safety in the editor before they can
 * be saved, so a catastrophic-backtracking (ReDoS) pattern never reaches the
 * persisted config or the terminal render loop.
 */
export function SyntaxHighlightingSettings({
  settings,
  onChange,
  visibleFields,
}: SyntaxHighlightingSettingsProps) {
  const [editor, setEditor] = useState<EditorState>(null);

  const show = (field: string) => !visibleFields || visibleFields.has(field);
  if (!show("syntaxHighlighting")) return null;

  const config = settings.syntaxHighlighting ?? defaultHighlightingConfig();
  const { enabled } = config;
  const customRules = config.customRules;

  /** Change the highlighting config, built from the freshest settings (#10211). */
  const updateConfig = (change: (current: SyntaxHighlightingConfig) => SyntaxHighlightingConfig) =>
    onChange((prev) => ({
      ...prev,
      syntaxHighlighting: change(prev.syntaxHighlighting ?? defaultHighlightingConfig()),
    }));

  const setMaster = (checked: boolean) => updateConfig((c) => ({ ...c, enabled: checked }));

  const setRule = (ruleId: string, checked: boolean) =>
    updateConfig((c) => ({ ...c, builtinRules: { ...c.builtinRules, [ruleId]: checked } }));

  const changeCustomRules = (change: (rules: HighlightRule[]) => HighlightRule[]) =>
    updateConfig((c) => ({ ...c, customRules: change(c.customRules) }));

  const handleSave = (rule: HighlightRule) => {
    changeCustomRules((rules) =>
      rules.some((r) => r.id === rule.id)
        ? updateCustomRule(rules, rule)
        : addCustomRule(rules, rule)
    );
    setEditor(null);
  };

  const editingRule =
    editor?.mode === "edit" ? customRules.find((r) => r.id === editor.id) : undefined;

  return (
    <div className="settings-panel__category">
      <SettingsSectionHeading>Syntax highlighting</SettingsSectionHeading>
      <SettingsField
        anchor={settingAnchor("syntaxHighlighting")}
        label="Enable syntax highlighting"
        hint="Color errors, URLs, paths and IPs in plain terminal output."
        help="Recognizable patterns such as errors, URLs, paths and IP addresses are colored. Colors the remote server already set via ANSI are never overridden."
        hintTestId="settings-syntax-highlighting-enabled-hint"
        helpTestId="settings-syntax-highlighting-enabled-help"
        defaultState={registeredDefaultState("syntaxHighlighting", settings, () =>
          setMaster(DEFAULT_HIGHLIGHTING_ENABLED)
        )}
      >
        <Toggle
          checked={enabled}
          onCheckedChange={setMaster}
          data-testid="settings-syntax-highlighting-enabled"
        />
      </SettingsField>

      <div className={`syntax-rules${enabled ? "" : " syntax-rules--dimmed"}`}>
        <span className="syntax-rules__heading">Built-in rules</span>
        {BUILTIN_RULES.map((rule) => {
          const ruleEnabled = config.builtinRules[rule.id] ?? rule.enabled;
          const color = getThemedRuleColor(rule.id);
          return (
            <ListRow as="div" key={rule.id}>
              <Checkbox
                checked={ruleEnabled}
                onCheckedChange={(checked) => setRule(rule.id, checked)}
                disabled={!enabled}
                aria-label={rule.name}
                data-testid={`syntax-rule-${rule.id}`}
              />
              <span
                className="syntax-rule__swatch"
                style={{ backgroundColor: color }}
                aria-hidden="true"
              />
              <span className="syntax-rule__name">{rule.name}</span>
              <span className="syntax-rule__example" style={{ color }}>
                {RULE_EXAMPLES[rule.id] ?? rule.name}
              </span>
            </ListRow>
          );
        })}
      </div>

      <div className={`syntax-rules${enabled ? "" : " syntax-rules--dimmed"}`}>
        <div className="syntax-rules__header">
          <span className="syntax-rules__heading">Custom rules</span>
          <Button
            variant="ghost"
            size="sm"
            icon={<Plus size={ICON_SIZE.sm} />}
            onClick={() => setEditor({ mode: "new" })}
            disabled={editor !== null}
            data-testid="syntax-custom-rule-add"
          >
            Add rule
          </Button>
        </div>

        {customRules.length === 0 && editor?.mode !== "new" ? (
          <ListEmptyState
            title="No custom rules yet"
            hint="Use Add rule to highlight your own patterns in every terminal."
            data-testid="syntax-custom-rules-empty"
          />
        ) : null}

        {customRules.map((rule, index) => {
          const color = normalizeHexColor(rule.style.color) ?? rule.style.color;
          const isEditing = editor?.mode === "edit" && editor.id === rule.id;
          if (isEditing) return null;
          return (
            <ListRow as="div" key={rule.id} data-testid={`syntax-custom-rule-${rule.id}`}>
              <Checkbox
                checked={rule.enabled}
                onCheckedChange={(checked) =>
                  changeCustomRules((rules) =>
                    updateCustomRule(rules, { ...rule, enabled: checked })
                  )
                }
                disabled={editor !== null}
                aria-label={`Enable ${rule.name}`}
                data-testid={`syntax-custom-rule-enabled-${rule.id}`}
              />
              <span
                className="syntax-rule__swatch"
                style={{ backgroundColor: color }}
                aria-hidden="true"
              />
              <span className="syntax-rule__name">{rule.name}</span>
              <code className="syntax-custom-rule__pattern">{rule.pattern}</code>
              <div className="syntax-custom-rule__actions">
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon={<ChevronUp size={ICON_SIZE.sm} />}
                  aria-label={`Move ${rule.name} up`}
                  disabled={editor !== null || index === 0}
                  onClick={() =>
                    changeCustomRules((rules) => moveCustomRule(rules, index, index - 1))
                  }
                  data-testid={`syntax-custom-rule-up-${rule.id}`}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon={<ChevronDown size={ICON_SIZE.sm} />}
                  aria-label={`Move ${rule.name} down`}
                  disabled={editor !== null || index === customRules.length - 1}
                  onClick={() =>
                    changeCustomRules((rules) => moveCustomRule(rules, index, index + 1))
                  }
                  data-testid={`syntax-custom-rule-down-${rule.id}`}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon={<Pencil size={ICON_SIZE.sm} />}
                  aria-label={`Edit ${rule.name}`}
                  disabled={editor !== null}
                  onClick={() => setEditor({ mode: "edit", id: rule.id })}
                  data-testid={`syntax-custom-rule-edit-${rule.id}`}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon={<Trash2 size={ICON_SIZE.sm} />}
                  aria-label={`Delete ${rule.name}`}
                  disabled={editor !== null}
                  onClick={() => changeCustomRules((rules) => removeCustomRule(rules, rule.id))}
                  data-testid={`syntax-custom-rule-delete-${rule.id}`}
                />
              </div>
            </ListRow>
          );
        })}

        {editor !== null ? (
          <CustomRuleEditor
            rule={editingRule}
            config={config}
            onSave={handleSave}
            onCancel={() => setEditor(null)}
          />
        ) : null}
      </div>
    </div>
  );
}
