import type { ReactNode } from "react";
import { Badge } from "@/components/ui";
import "./ShortcutRowLabel.css";

/** Props of {@link ShortcutRowLabel}. */
interface ShortcutRowLabelProps {
  /** The action's name ({@link ShortcutListRow.name}). */
  name: string;
  /** The user changed its key: the shared "Changed" badge (#6698). */
  changed: boolean;
  /** Where it works, or `null` for everywhere. */
  scopeHint: string | null;
  /** Test ids of the name, the badge and the hint. */
  nameTestId?: string;
  changedTestId?: string;
  scopeTestId?: string;
  /** Further sub-lines of the list, under the hint. */
  children?: ReactNode;
}

/**
 * The action cell of every shortcut list (#9774): the name, the "Changed"
 * badge and where the action works, the same in the shortcuts overlay and
 * Settings ▸ Keyboard. The cheat sheet prints the same three parts.
 */
export function ShortcutRowLabel({
  name,
  changed,
  scopeHint,
  nameTestId,
  changedTestId,
  scopeTestId,
  children,
}: ShortcutRowLabelProps) {
  return (
    <>
      <span className="shortcut-row__name" data-testid={nameTestId}>
        {name}
      </span>
      {changed && (
        // The one state worth a tag (#6698): unchanged rows stay quiet (#6561).
        <Badge className="shortcut-row__changed" data-testid={changedTestId}>
          Changed
        </Badge>
      )}
      {scopeHint && (
        <small className="shortcut-row__scope" data-testid={scopeTestId}>
          {scopeHint}
        </small>
      )}
      {children}
    </>
  );
}
