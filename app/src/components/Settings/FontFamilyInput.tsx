import { Select, SelectGroup, SelectItem, SelectLabel, SelectSeparator } from "@/components/ui";
import { DefaultTextInput } from "./DefaultTextInput";
import { cssFamily } from "./fontCheck";
import { fontListFor, pickedFont } from "./monospaceFonts";
import "./FontFamilyInput.css";

/** Picker value of the "default font chain" entry (an empty setting). */
export const DEFAULT_FONT_OPTION = "__default__";

export interface FontFamilyInputProps {
  /** The stored CSS font list; `undefined` follows the default chain. */
  value: string | undefined;
  /** Called with the new font list, or `undefined` for the default chain. */
  onChange: (value: string | undefined) => void;
  /** Installed monospace fonts to pick from, or `null` to show the text field only. */
  fonts: readonly string[] | null;
  /**
   * What an empty setting follows, shown as the picker's unset entry (and the
   * text field's placeholder without a picker). Defaults to "Default font
   * chain"; a workspace override names the inherited global font (#6680).
   */
  defaultLabel?: string;
  /** Accessible name of the text field; {@link SettingsField} injects it from its label. */
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  /** Prefix of the `-input` and `-picker` test ids. */
  "data-testid"?: string;
}

/**
 * The Font family setting (#6536): a list of the installed monospace fonts
 * that writes the CSS font list for the user, above the free-text CSS list for
 * power users. Each font is listed in its own face. A setting the list does
 * not cover (a longer list, a font not offered) shows as "Custom font list".
 * Beside the picker the text field reads "or type a CSS font list", so the two
 * controls do not both read "Default font chain".
 */
export function FontFamilyInput({
  value,
  onChange,
  fonts,
  defaultLabel = "Default font chain",
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "data-testid": testId,
}: FontFamilyInputProps) {
  const picked = fonts ? pickedFont(value, fonts) : undefined;
  const pickerValue = !value ? DEFAULT_FONT_OPTION : (picked ?? "");

  const handlePick = (choice: string) => {
    onChange(choice === DEFAULT_FONT_OPTION ? undefined : fontListFor(choice));
  };

  return (
    <div className="font-family-input">
      {fonts && (
        <Select
          value={pickerValue}
          onChange={handlePick}
          placeholder="Custom font list"
          aria-label="Installed monospace fonts"
          matchTriggerWidth
          data-testid={testId ? `${testId}-picker` : undefined}
        >
          <SelectItem value={DEFAULT_FONT_OPTION}>{defaultLabel}</SelectItem>
          {fonts.length > 0 && <SelectSeparator />}
          {fonts.length > 0 && (
            <SelectGroup>
              <SelectLabel>Installed monospace fonts</SelectLabel>
              {fonts.map((family) => (
                <SelectItem key={family} value={family} style={{ fontFamily: cssFamily(family) }}>
                  {family}
                </SelectItem>
              ))}
            </SelectGroup>
          )}
        </Select>
      )}
      <DefaultTextInput
        value={value}
        defaultLabel={fonts ? "or type a CSS font list" : defaultLabel}
        onChange={onChange}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        data-testid={testId}
      />
    </div>
  );
}
