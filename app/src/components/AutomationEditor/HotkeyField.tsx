import { useState } from "react";
import type React from "react";
import { Field, Input } from "@/components/ui";
import { recordedKeyFromEvent, shellKeepsKeyText } from "@/components/Settings/keybindingRecorder";
import {
  findShortcutOwner,
  hotkeyComboOf,
  hotkeyRefusalText,
  shortcutTakenText,
} from "@/components/Settings/shortcutKeyRules";
import {
  eventMatchesCombo,
  formatBindingForDisplay,
  isShellReservedKey,
  parseBinding,
  serializeCombo,
} from "@/services/keybindings";
import type { Automation } from "@/types/generated/Automation";
import type { KeyCombo } from "@/types/keybindings";

/** Props of {@link HotkeyField}. */
export interface HotkeyFieldProps {
  index: number;
  binding: string;
  error?: string;
  /** The other automations, whose hotkeys may be the same. */
  automations: readonly Automation[];
  onChange: (binding: string) => void;
}

/**
 * Who else answers to the keys, so that this automation does not start, or
 * `null`. The shared conflict check of both recorders (#9142).
 */
export function hotkeyConflict(
  binding: string,
  automations: readonly Automation[]
): { keys: string; user: string; text: string } | null {
  const combo = hotkeyComboOf(binding);
  if (!combo) return null;
  const owner = findShortcutOwner(combo, { automations });
  if (!owner) return null;
  return {
    keys: formatBindingForDisplay(combo),
    user: owner.label,
    text: `${shortcutTakenText(combo, owner)} It will not start this automation.`,
  };
}

/**
 * The keys of a hotkey trigger, taken from what is pressed. Tab still
 * moves on and Escape still closes; Backspace clears. It says who else uses them.
 */
export function HotkeyField({ index, binding, error, automations, onChange }: HotkeyFieldProps) {
  const [note, setNote] = useState<string | null>(null);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const modified = e.ctrlKey || e.altKey || e.metaKey;
    if (!modified && (e.key === "Tab" || e.key === "Escape" || e.key === "Enter")) return;
    const pressed = recordedKeyFromEvent(e.nativeEvent);
    if (pressed.kind === "ignore") return;
    e.preventDefault();
    e.stopPropagation();
    if (!modified && (e.key === "Backspace" || e.key === "Delete")) {
      setNote(null);
      onChange("");
      return;
    }
    if (pressed.kind === "dead-key") {
      setNote("That key starts an accent on your keyboard layout. Pick another one.");
      return;
    }
    const refused = hotkeyRefusalText(pressed.combo);
    const { key } = pressed.combo;
    // A letter as it is printed on its key.
    const written = serializeCombo({
      ...pressed.combo,
      key: /^[a-z]$/.test(key) ? key.toUpperCase() : key,
    });
    if (refused) {
      setNote(refused);
    } else if (!eventMatchesCombo(e.nativeEvent, parseBinding(written) as KeyCombo)) {
      setNote("That key cannot be a hotkey. Pick another one.");
    } else {
      setNote(isShellReservedKey(e.nativeEvent) ? shellKeepsKeyText(pressed.combo) : null);
      onChange(written);
    }
  };

  const conflict = hotkeyConflict(binding, automations);
  const warning = note ?? conflict?.text ?? null;
  return (
    <Field
      label="Hotkey (press the keys)"
      htmlFor={`automation-trigger-binding-${index}`}
      error={error}
      hint={warning ?? undefined}
      hintVariant="warning"
    >
      <Input
        id={`automation-trigger-binding-${index}`}
        value={binding}
        error={Boolean(error)}
        placeholder="e.g. Ctrl+Alt+H"
        autoComplete="off"
        spellCheck={false}
        onKeyDown={handleKeyDown}
        onChange={(e) => {
          setNote(null);
          onChange(e.target.value);
        }}
        data-testid={`automation-trigger-binding-${index}`}
      />
    </Field>
  );
}
