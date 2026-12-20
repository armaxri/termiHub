import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { BLOCKED_GLYPH } from "@/components/Sidebar/wordMark";
import { Button, Checkbox } from "@/components/ui";
import type { MobaxtermSession } from "@/types/connection";
import { folderLabel } from "@/services/mobaxtermImport";
import { PRESENT_COPY_LABEL, PRESENT_SKIPPED_LABEL } from "@/services/importPresence";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { missingLocalNote } from "@/services/importLocalPaths";
import { MissingKeyFilesFix } from "./MissingKeyFilesFix";

interface MobaxtermSessionListProps {
  /** Sessions that can be imported. */
  importable: MobaxtermSession[];
  /** Sessions that cannot be imported, each with its `skipReason`. */
  skipped: MobaxtermSession[];
  /** Keys of the selected importable sessions. */
  selected: Set<string>;
  /** Keys of the importable sessions already in termiHub (#6812). */
  present?: Set<string>;
  onToggle: (key: string) => void;
  onToggleAll: () => void;
  /** Import every present session again as a copy, or skip them all (#6812). */
  onCopyAll?: (copy: boolean) => void;
  /**
   * Swap in sessions the preview changed — key files re-pointed by "Look for
   * them in…" (#7196). Without it the fix is not offered.
   */
  onSessionsChange?: (updated: MobaxtermSession[]) => void;
  /** Prefix of the rows' test ids; the PuTTY import reuses this list (#6583). */
  testIdPrefix?: string;
}

const EMPTY: Set<string> = new Set();

/** `SSH · netops@10.0.0.1 · Lab / Switches`, leaving out empty parts. */
function metaLine(session: MobaxtermSession): string {
  return [session.sessionType, session.target, folderLabel(session.folderPath)]
    .filter((part) => part.length > 0)
    .join(" · ");
}

/** What happens to the sessions already in termiHub, with the switch for all of them. */
function PresentSummary({
  present,
  copies,
  onCopyAll,
  testIdPrefix,
}: {
  present: number;
  copies: number;
  onCopyAll?: (copy: boolean) => void;
  testIdPrefix: string;
}) {
  const sessions = (n: number) => `${n} session${n === 1 ? "" : "s"}`;
  const text =
    copies === 0
      ? `${sessions(present)} already in this folder ${present === 1 ? "is" : "are"} skipped.`
      : `${copies} of ${sessions(present)} already in this folder will be imported again as copies.`;
  return (
    <div className="mobaxterm-import__present-summary" data-testid={`${testIdPrefix}-present`}>
      <span className="bulk-ssh-import__summary">{text}</span>
      {onCopyAll && (
        <Button
          variant="link"
          size="sm"
          onClick={() => onCopyAll(copies === 0)}
          data-testid={`${testIdPrefix}-copy-all`}
        >
          {copies === 0 ? "Import them again as copies" : "Skip them"}
        </Button>
      )}
    </div>
  );
}

/**
 * The preview list of the MobaXterm import (#4850): every importable session
 * with a checkbox, its type, target and MobaXterm folder, plus any notes on
 * settings that were not carried over and any key file, serial port or start
 * folder that is not on this computer (#7196); then the skipped sessions with the
 * reason each one cannot be imported. Sessions already in termiHub (#6812)
 * are marked, start unticked, and can be imported again as copies one by one
 * or all at once.
 */
export function MobaxtermSessionList({
  importable,
  skipped,
  selected,
  present = EMPTY,
  onToggle,
  onToggleAll,
  onCopyAll,
  onSessionsChange,
  testIdPrefix = "mobaxterm-import",
}: MobaxtermSessionListProps) {
  const copies = [...present].filter((key) => selected.has(key)).length;
  const allSelected = importable.length > 0 && selected.size === importable.length;
  const someSelected = selected.size > 0 && !allSelected;

  return (
    <div className="mobaxterm-import__lists">
      {importable.length > 0 && (
        <>
          <div className="bulk-ssh-import__selectall">
            <Checkbox
              checked={allSelected ? true : someSelected ? "indeterminate" : false}
              onCheckedChange={onToggleAll}
              aria-label="Select all sessions"
              data-testid={`${testIdPrefix}-select-all`}
            />
            <span className="bulk-ssh-import__selectall-label">
              {selected.size} of {importable.length} selected
            </span>
          </div>
          {onSessionsChange && (
            <MissingKeyFilesFix
              sessions={importable}
              onSessionsChange={onSessionsChange}
              testIdPrefix={testIdPrefix}
            />
          )}
          {present.size > 0 && (
            <PresentSummary
              present={present.size}
              copies={copies}
              onCopyAll={onCopyAll}
              testIdPrefix={testIdPrefix}
            />
          )}
          <ul className="ssh-config-import__list" data-testid={`${testIdPrefix}-list`}>
            {importable.map((session) => (
              <li key={session.key}>
                <label
                  className="bulk-ssh-import__row"
                  data-testid={`${testIdPrefix}-row-${session.key}`}
                >
                  <Checkbox
                    checked={selected.has(session.key)}
                    onCheckedChange={() => onToggle(session.key)}
                    aria-label={`Select ${session.name}`}
                    data-testid={`${testIdPrefix}-check-${session.key}`}
                  />
                  <span className="ssh-config-import__row-text">
                    <span className="ssh-config-import__row-name">{session.name}</span>
                    <span className="ssh-config-import__row-chain">{metaLine(session)}</span>
                    {present.has(session.key) && (
                      <span
                        className="bulk-ssh-import__present"
                        data-testid={`${testIdPrefix}-present-${session.key}`}
                      >
                        {selected.has(session.key) ? PRESENT_COPY_LABEL : PRESENT_SKIPPED_LABEL}
                      </span>
                    )}
                    {/* The icon beside the note's first line, the text in its own
                        box, so a wrapped note keeps its icon at the top (#7524). */}
                    {session.notes.map((note) => (
                      <span key={note} className="mobaxterm-import__note">
                        <MEANING_ICONS.warning
                          className={MEANING_TONE_CLASS.warning}
                          size={ICON_SIZE.xs}
                          aria-hidden
                        />
                        <span>{note}</span>
                      </span>
                    ))}
                    {(session.missingLocal ?? []).map((missing) => (
                      <span
                        key={missing.setting}
                        className="mobaxterm-import__note"
                        title={missing.path}
                        data-testid={`${testIdPrefix}-missing-${session.key}`}
                      >
                        <MEANING_ICONS.warning
                          className={MEANING_TONE_CLASS.warning}
                          size={ICON_SIZE.xs}
                          aria-hidden
                        />
                        <span>{missingLocalNote(missing)}</span>
                      </span>
                    ))}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}

      {skipped.length > 0 && (
        <section className="mobaxterm-import__skipped" data-testid={`${testIdPrefix}-skipped`}>
          <h3 className="mobaxterm-import__skipped-title">Not imported ({skipped.length})</h3>
          <ul className="ssh-config-import__list">
            {skipped.map((session) => (
              <li
                key={session.key}
                className="mobaxterm-import__skipped-row"
                data-testid={`${testIdPrefix}-skip-${session.key}`}
              >
                <BLOCKED_GLYPH
                  size={ICON_SIZE.sm}
                  aria-hidden
                  className="mobaxterm-import__skipped-icon"
                />
                <span className="ssh-config-import__row-text">
                  <span className="ssh-config-import__row-name">{session.name}</span>
                  <span className="ssh-config-import__row-chain">{metaLine(session)}</span>
                  <span className="mobaxterm-import__reason">{session.skipReason}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
