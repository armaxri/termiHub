import { useState, type ReactNode } from "react";
import { Ban, Pipette } from "lucide-react";
import { Field, Tooltip } from "@/components/ui";
import { ColorPickerDialog } from "@/components/Terminal/ColorPickerDialog";
import { useIconSurfaces } from "@/hooks/useIconSurfaces";
import { ICON_COLOR_PALETTE, isHexIconColor, resolveIconColor } from "@/utils/connectionIconStyle";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./ConnectionEditor.css";

export interface IconColorFieldProps {
  /** Palette name, `#rrggbb`, or unset (the default color). */
  iconColor: string | undefined;
  onChange: (color: string | undefined) => void;
  /** Hint under the swatches. */
  hint: string;
  /**
   * The edited items do not share one color (#7231): no swatch is checked and
   * the label says "(mixed)" until the user picks one.
   */
  mixed?: boolean;
  /** An action beside the label, e.g. putting a (mixed) field back (#7328). */
  labelAccessory?: ReactNode;
}

/**
 * The icon color swatches (#5008): the default, the theme-aware palette and a
 * custom color. Each swatch previews the shade the active theme draws.
 */
export function IconColorField({
  iconColor,
  onChange,
  hint,
  mixed = false,
  labelAccessory,
}: IconColorFieldProps) {
  const [customOpen, setCustomOpen] = useState(false);
  const surfaces = useIconSurfaces();
  const color = mixed ? undefined : iconColor;
  const customHex = color && isHexIconColor(color) ? color : undefined;

  const swatchClass = (selected: boolean) =>
    `connection-editor__swatch${selected ? " connection-editor__swatch--selected" : ""}`;

  return (
    <>
      <Field
        variant="settings"
        label={mixed ? "Icon color (mixed)" : "Icon color"}
        hint={hint}
        labelAccessory={labelAccessory}
      >
        <>
          <div
            className="connection-editor__swatches"
            role="radiogroup"
            aria-label="Icon color"
            data-testid="connection-editor-icon-color"
            data-mixed={mixed || undefined}
          >
            {/* Each swatch names itself in the shared tooltip, on hover and on
                focus, never a native title (#9896). */}
            <Tooltip content="Default">
              <button
                type="button"
                role="radio"
                aria-checked={!mixed && !color}
                aria-label="Default color"
                className={swatchClass(!mixed && !color)}
                onClick={() => onChange(undefined)}
                data-testid="icon-color-swatch-default"
              >
                <Ban size={ICON_SIZE.sm} aria-hidden="true" />
              </button>
            </Tooltip>
            {ICON_COLOR_PALETTE.map((entry) => (
              <Tooltip key={entry.name} content={entry.label}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={color === entry.name}
                  aria-label={entry.label}
                  className={swatchClass(color === entry.name)}
                  onClick={() => onChange(entry.name)}
                  data-testid={`icon-color-swatch-${entry.name}`}
                >
                  <span
                    className="connection-editor__swatch-dot"
                    style={{ backgroundColor: resolveIconColor(entry.name, surfaces) }}
                  />
                </button>
              </Tooltip>
            ))}
            <Tooltip content="Custom…">
              <button
                type="button"
                role="radio"
                aria-checked={customHex !== undefined}
                aria-label={customHex ? `Custom color ${customHex}` : "Custom color"}
                className={swatchClass(customHex !== undefined)}
                onClick={() => setCustomOpen(true)}
                data-testid="icon-color-swatch-custom"
              >
                {customHex ? (
                  <span
                    className="connection-editor__swatch-dot"
                    style={{ backgroundColor: resolveIconColor(customHex, surfaces) }}
                  />
                ) : (
                  <Pipette size={ICON_SIZE.sm} aria-hidden="true" />
                )}
              </button>
            </Tooltip>
          </div>
        </>
      </Field>
      <ColorPickerDialog
        open={customOpen}
        onOpenChange={setCustomOpen}
        currentColor={customHex}
        onColorChange={(c) => onChange(c ?? undefined)}
      />
    </>
  );
}
