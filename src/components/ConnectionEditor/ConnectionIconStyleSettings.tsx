import { useState } from "react";
import { Smile } from "lucide-react";
import { Button, Field, Input } from "@/components/ui";
import { EmojiPickerDialog } from "./EmojiPickerDialog";
import { IconColorField } from "./IconColorField";
import { ICON_SIZE } from "@/components/ui/iconSize";
// The swatch styles live with the editor; imported here so the folder
// Appearance dialog (#5020) gets them without the editor mounted.
import "./ConnectionEditor.css";

const DEFAULT_COLOR_HINT =
  "Tints the connection icon in the sidebar and on tabs. Colors are adjusted to stay readable in light and dark themes.";
const DEFAULT_EMOJI_HINT =
  "One emoji shown instead of the icon. Choose one from the picker, or type or paste it.";

export interface ConnectionIconStyleSettingsProps {
  /** Palette name, `#rrggbb`, or unset. */
  iconColor: string | undefined;
  onIconColorChange: (color: string | undefined) => void;
  /** Raw emoji input; validated by the editor's zod schema. */
  iconEmoji: string | undefined;
  onIconEmojiChange: (emoji: string | undefined) => void;
  /** Inline validation message for the emoji field. */
  iconEmojiError?: string | null;
  /** Hint under the colour swatches; defaults to the connection wording. */
  colorHint?: string;
  /** Hint under the emoji field; defaults to the connection wording. */
  emojiHint?: string;
}

/**
 * Icon colour swatches and emoji input for the connection editor's Appearance
 * tab (#5008) and the folder Appearance dialog (#5020). Swatches preview the shade the active theme will actually draw.
 */
export function ConnectionIconStyleSettings({
  iconColor,
  onIconColorChange,
  iconEmoji,
  onIconEmojiChange,
  iconEmojiError,
  colorHint = DEFAULT_COLOR_HINT,
  emojiHint = DEFAULT_EMOJI_HINT,
}: ConnectionIconStyleSettingsProps) {
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  return (
    <>
      <IconColorField iconColor={iconColor} onChange={onIconColorChange} hint={colorHint} />

      <Field
        variant="settings"
        label="Emoji icon"
        htmlFor="connection-editor-icon-emoji"
        error={iconEmojiError ?? undefined}
        hint={emojiHint}
      >
        <>
          <div className="connection-editor__color-row">
            <Input
              id="connection-editor-icon-emoji"
              className="connection-editor__emoji-input"
              value={iconEmoji ?? ""}
              placeholder="None"
              aria-label="Emoji icon"
              aria-invalid={iconEmojiError ? true : undefined}
              error={Boolean(iconEmojiError)}
              onChange={(e) => {
                const next = e.target.value.trim();
                onIconEmojiChange(next === "" ? undefined : next);
              }}
              data-testid="connection-editor-icon-emoji"
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setEmojiPickerOpen(true)}
              data-testid="connection-editor-choose-icon-emoji"
            >
              <Smile size={ICON_SIZE.sm} aria-hidden="true" /> Choose…
            </Button>
            {iconEmoji && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onIconEmojiChange(undefined)}
                data-testid="connection-editor-clear-icon-emoji"
              >
                Clear
              </Button>
            )}
          </div>
        </>
      </Field>

      <EmojiPickerDialog
        open={emojiPickerOpen}
        onOpenChange={setEmojiPickerOpen}
        onEmojiSelect={(emoji) => onIconEmojiChange(emoji)}
      />
    </>
  );
}
