import type { KeyBinding } from "@/types/keybindings";
import type { KeybindingCollision } from "@/services/keybindings";
import { Button } from "@/components/ui";
import { InlineStatus } from "@/components/ui/InlineStatus";
import { joinWords, quoteName } from "@/utils/joinWords";
// The note's look lives with Settings ▸ Keyboard; the shortcuts overlay shows
// the same note (#8917), also before Settings was ever opened.
import "./KeyboardSettings.css";

/** The actions a row shares its key with, and which of them runs (#8910). */
export interface RowCollision {
  /** The other actions on the same key, in declaration order. */
  others: KeyBinding[];
  /** The one that runs on that key: the first declared. */
  winner: KeyBinding;
}

/**
 * The rows `action` shares its key with, from
 * {@link findKeybindingCollisions}'s result; `null` when it shares none.
 */
export function rowCollisionOf(
  collisions: ReadonlyMap<string, KeybindingCollision>,
  bindings: readonly KeyBinding[],
  action: string
): RowCollision | null {
  const found = collisions.get(action);
  if (!found) return null;
  const byAction = (id: string) => bindings.find((b) => b.action === id);
  const others = found.others.map(byAction).filter((b): b is KeyBinding => b !== undefined);
  const winner = byAction(found.winner);
  return others.length > 0 && winner ? { others, winner } : null;
}

export interface KeybindingCollisionNoteProps {
  binding: KeyBinding;
  collision: RowCollision;
  /** Go to the first other action on the key. */
  onShow: () => void;
  /** Record a new shortcut for this row. */
  onChange: () => void;
  /** Columns the note spans: Settings' table has 3, the shortcuts overlay's 2 (#8917). */
  colSpan?: number;
}

/**
 * The line under a row whose key another action also has (#8910): "Also used
 * by “Open settings”. Only “Toggle sidebar” runs." It stays while the
 * collision does, however it came in (Reset to default, an update's new
 * default, an import), with the recorder's conflict look (#8406).
 */
export function KeybindingCollisionNote({
  binding,
  collision,
  onShow,
  onChange,
  colSpan = 3,
}: KeybindingCollisionNoteProps) {
  const { action } = binding;
  const others = joinWords(collision.others.map((b) => quoteName(b.label)));
  const text = `Also used by ${others}. Only ${quoteName(collision.winner.label)} runs.`;
  return (
    <tr className="keyboard-settings__notice-row">
      <td colSpan={colSpan}>
        <div className="keyboard-settings__conflict" data-testid={`keybinding-collision-${action}`}>
          {/* The notice's look and its inline "Show" link (#8406). */}
          <InlineStatus
            kind="warning"
            testId={`keybinding-collision-text-${action}`}
            message={
              <>
                {text}{" "}
                <Button
                  variant="link"
                  size="sm"
                  onClick={onShow}
                  data-testid={`keybinding-collision-show-${action}`}
                >
                  {`Show ${quoteName(collision.others[0].label)}`}
                </Button>
              </>
            }
          />
          <span className="keyboard-settings__conflict-actions">
            <Button
              variant="secondary"
              size="sm"
              onClick={onChange}
              aria-label={`Change the shortcut of ${binding.label}`}
              data-testid={`keybinding-collision-change-${action}`}
            >
              Change
            </Button>
          </span>
        </div>
      </td>
    </tr>
  );
}
