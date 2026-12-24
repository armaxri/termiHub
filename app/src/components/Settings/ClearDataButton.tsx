import { Button, type ButtonProps } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/** Props for {@link ClearDataButton}: a {@link Button} without its look props. */
export type ClearDataButtonProps = Omit<ButtonProps, "variant" | "size" | "icon" | "iconOnly">;

/**
 * The one clear/forget button of Settings (#8405): secondary, small, with the
 * `clearData` glyph. Stored data, Sessions and Trusted hosts all draw their
 * clear and forget actions with it, so the same action has one look.
 */
export function ClearDataButton(props: ClearDataButtonProps) {
  return (
    <Button
      variant="secondary"
      size="sm"
      icon={<MEANING_ICONS.clearData size={ICON_SIZE.xs} aria-hidden="true" />}
      {...props}
    />
  );
}
