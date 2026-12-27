import type { VaultConflict, VaultConflictStrategy } from "@/types/credential";
import { BreakableToken, Callout, Disclosure, RadioGroup } from "@/components/ui";
import { showExactly } from "@/utils/showExactly";
import "./CredentialVault.css";
import "./ConflictChoice.css";

/**
 * The one choice for items a file holds that are saved differently here
 * (#8702). Restore backup (each section and the credentials) and Restore
 * passwords from an older export both use it: the same labels, the same
 * list of what differs and the same warning before anything is replaced.
 */

/** The two answers, worded once for every file the choice comes from. */
export const CONFLICT_CHOICE_LABELS: Record<VaultConflictStrategy, string> = {
  skip: "Keep the versions saved here",
  overwrite: "Use the versions in the file",
};

const CREDENTIAL_TYPE_LABELS: Record<string, string> = {
  password: "Password",
  key_passphrase: "Key passphrase",
  sudo_password: "Sudo password",
  field_secrets: "Other saved secrets",
};

/** "Prod DB — Password": one differing credential by owner and kind. */
export function vaultConflictName(conflict: VaultConflict): string {
  const owner = conflict.ownerName ?? conflict.connectionId;
  const type = CREDENTIAL_TYPE_LABELS[conflict.credentialType] ?? conflict.credentialType;
  return `${owner} — ${type}`;
}

/**
 * The differing items by name, with "and N more" for those counted but not
 * named (#8701).
 */
export function conflictNameList(names: readonly string[], count: number): string[] {
  const more = count - names.length;
  return more > 0 ? [...names, `and ${more} more`] : [...names];
}

/** The summary that opens the list of differing items. */
function conflictNamesSummary(count: number): string {
  return count === 1 ? "Which one differs" : "Which ones differ";
}

/**
 * The warning under "Use the versions in the file": what is replaced, and
 * whether a safety copy lets the user undo it.
 */
export function conflictOverwriteWarning(count: number, undoable: boolean): string {
  const what =
    count === 1
      ? "The one that differs is replaced with the version in the file."
      : `The ${count} that differ are replaced with the versions in the file.`;
  return undoable
    ? `${what} Your current setup is saved first, so you can undo this.`
    : `${what} This cannot be undone.`;
}

interface ConflictNamesProps {
  /** The names the file gives the differing items (may be fewer than `count`). */
  names: readonly string[];
  /** How many items differ in all. */
  count: number;
  "data-testid"?: string;
}

/** The differing items, behind the shared disclosure. */
export function ConflictNames({ names, count, "data-testid": testId }: ConflictNamesProps) {
  return (
    <Disclosure
      className="conflict-choice__names"
      data-testid={testId}
      summary={conflictNamesSummary(count)}
    >
      <ul>
        {conflictNameList(names, count).map((name, i) => (
          // Two items may share a name: the position keeps them apart.
          <li key={i}>
            <BreakableToken className="conflict-choice__name" text={showExactly(name)} />
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

interface ConflictChoiceProps {
  /** How many items differ. */
  count: number;
  /**
   * The differing items by name. Left out where the caller already lists
   * them above the choice (a restore section lists them even when it is not
   * ticked).
   */
  names?: readonly string[];
  value: VaultConflictStrategy;
  onChange: (value: VaultConflictStrategy) => void;
  /** What differs, plural and mid-sentence ("credentials", "macros"). */
  subject: string;
  /** Whether a safety copy is saved first, so replacing can be undone. */
  undoable?: boolean;
  /**
   * Test id of the choice; the radios are `<base>-skip` / `<base>-overwrite`,
   * the list `<base>-names` and the warning `<base>-warning`.
   */
  testIdBase: string;
}

/**
 * Keep the versions saved here, or use the file's: radios, the list of what
 * differs and, once the file's versions are chosen, what that replaces.
 */
export function ConflictChoice({
  count,
  names,
  value,
  onChange,
  subject,
  undoable = false,
  testIdBase,
}: ConflictChoiceProps) {
  return (
    <div className="conflict-choice" data-testid={testIdBase}>
      {names && <ConflictNames names={names} count={count} data-testid={`${testIdBase}-names`} />}
      <RadioGroup
        value={value}
        onValueChange={(v) => onChange(v as VaultConflictStrategy)}
        aria-label={`What to do with ${subject} that differ`}
        options={[
          {
            value: "skip",
            label: CONFLICT_CHOICE_LABELS.skip,
            "data-testid": `${testIdBase}-skip`,
          },
          {
            value: "overwrite",
            label: CONFLICT_CHOICE_LABELS.overwrite,
            "data-testid": `${testIdBase}-overwrite`,
          },
        ]}
      />
      {value === "overwrite" &&
        (undoable ? (
          <p className="credential-vault__note" data-testid={`${testIdBase}-warning`}>
            {conflictOverwriteWarning(count, undoable)}
          </p>
        ) : (
          <Callout tone="warning" data-testid={`${testIdBase}-warning`}>
            {conflictOverwriteWarning(count, undoable)}
          </Callout>
        ))}
    </div>
  );
}
