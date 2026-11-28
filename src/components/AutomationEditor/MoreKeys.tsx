import { Button } from "@/components/ui";
import { escapeMacroStepData } from "./keysFormat";
import { KEY_GROUPS, SPOKEN } from "./keyNames";

/** Props of {@link MoreKeys}. */
export interface MoreKeysProps {
  /** Path of the step, for the test ids. */
  path: string;
  /** Insert `text`, in the notation of the rows, where the caret was. */
  onInsert: (text: string) => void;
}

/**
 * The keys that have no letter (B-013), each inserted with a click: nobody has to
 * know that Arrow up is `⎋[A`. Any other byte can still be written.
 */
export function MoreKeys({ path, onInsert }: MoreKeysProps) {
  return (
    <div className="type-keys__palette" data-testid={`automation-editor-keys-more-text-${path}`}>
      {KEY_GROUPS.map((group) => (
        <div key={group.title} className="type-keys__group" role="group" aria-label={group.title}>
          <span className="type-keys__group-title">{group.title}</span>
          <span className="type-keys__group-keys">
            {group.keys.map(({ name, data }) => (
              <Button
                key={name}
                variant="secondary"
                size="xs"
                aria-label={SPOKEN[name] ?? name}
                onClick={() => onInsert(escapeMacroStepData(data))}
                data-testid={`automation-editor-keys-key-${path}-${name}`}
              >
                {name}
              </Button>
            ))}
          </span>
        </div>
      ))}
      <p className="type-keys__hint">
        Or write any other byte as <code>\xHH</code> (two hex digits), and a backslash as{" "}
        <code>\\</code>.
      </p>
    </div>
  );
}
