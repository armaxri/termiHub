import type { BackupSectionPreview, RestoreMode } from "@/types/backup";
import type { VaultConflictStrategy } from "@/types/credential";
import { Checkbox, Select } from "@/components/ui";
import { t } from "@/i18n/catalog";
import { countOf } from "./storedData";
import { midSentence } from "./backupExportForm";
import { ConflictChoice, ConflictNames } from "./ConflictChoice";

/** How the user chose to restore one section. */
export interface SectionChoice {
  include: boolean;
  mode: RestoreMode;
  conflicts: VaultConflictStrategy;
}

interface BackupSectionRowProps {
  section: BackupSectionPreview;
  choice: SectionChoice | undefined;
  /** Whether the section can be restored (not newer / invalid / unknown). */
  restorable: boolean;
  onChange: (patch: Partial<SectionChoice>) => void;
  /** Whether a safety copy is saved first, so a replaced item can be restored. */
  undoable?: boolean;
}

/**
 * Whether the backup holds nothing a merge would add or change (#8701): no
 * new items, none that differ and no note about what a restore would bring
 * (moved passwords, publisher keys). Settings has no items to count, so it
 * never counts as unchanged.
 */
export function isNothingNew(section: BackupSectionPreview): boolean {
  return (
    section.id !== "settings" &&
    section.newCount === 0 &&
    section.conflictCount === 0 &&
    section.notes.length === 0
  );
}

/**
 * One-line summary of a previewed section's items against the current store.
 * Settings has no items to count: say that the backup holds them, not "not
 * included" (#7248). What Replace does is said once, under the list (#7956).
 */
export function sectionSummary(section: BackupSectionPreview): string {
  if (section.id === "settings") return t("backupRestore.settings.inBackup");
  // Nothing a merge would add or change (#8701): say so, not "0 new".
  if (isNothingNew(section)) {
    return `${section.itemCount} in backup · nothing new`;
  }
  const parts = [`${section.itemCount} in backup`, `${section.newCount} new`];
  if (section.conflictCount > 0) parts.push(countOf(section.conflictCount, "differs", "differ"));
  if (section.unchangedCount > 0) parts.push(`${section.unchangedCount} unchanged`);
  return parts.join(" · ");
}

/**
 * Under a replace-only section left out of the restore (the default, #5824):
 * what happens now, and what ticking it would do. The one sentence that says
 * so: the summary beside the name only says the backup holds them (#7622).
 */
export function keepCurrentText(section: BackupSectionPreview): string {
  const name = section.label.charAt(0).toLowerCase() + section.label.slice(1);
  return `Your current ${name} stay as they are. Tick to replace all of them with the backup's (no merge).`;
}

/** One section in the restore preview: include, merge/replace, conflicts. */
export function BackupSectionRow({
  section,
  choice,
  restorable,
  onChange,
  undoable = false,
}: BackupSectionRowProps) {
  const id = `backup-restore-${section.id}`;
  const included = restorable && (choice?.include ?? false);
  // Trust stores always keep the current keys on a conflict: no choice to offer.
  const showConflicts =
    included &&
    choice?.mode === "merge" &&
    section.conflictCount > 0 &&
    !section.conflictsKeepExisting;
  return (
    <li className="backup-restore__row" data-testid={`backup-restore-section-${section.id}`}>
      <Checkbox
        id={id}
        checked={included}
        onCheckedChange={(include) => onChange({ include })}
        disabled={!restorable}
        data-testid={`backup-restore-include-${section.id}`}
      />
      <div className="backup-restore__body">
        {/* The select sits on its label's line; the explanation goes below (#6732). */}
        <div className="backup-restore__head">
          <label
            htmlFor={id}
            className="backup-restore__label"
            data-disabled={!restorable || undefined}
          >
            <span className="backup-restore__name">{section.label}</span>
            <span className="backup-restore__detail">
              {restorable ? sectionSummary(section) : section.message}
              {section.status === "migrated" &&
                ` · upgraded from format v${section.schemaVersion} to v${section.supportedVersion}`}
            </span>
          </label>
          {included && (
            <div className="backup-restore__controls">
              <Select
                value={choice?.mode}
                onChange={(mode) => onChange({ mode: mode as RestoreMode })}
                aria-label={`How to restore ${section.label}`}
                data-testid={`backup-restore-mode-${section.id}`}
                options={[
                  { value: "merge", label: "Merge", disabled: !section.supportsMerge },
                  { value: "replace", label: "Replace" },
                ]}
              />
            </div>
          )}
        </div>
        {restorable && section.conflictCount > 0 && (
          // Which items differ, so the choice is no blind pick (#8701). Listed
          // even while the section is not ticked; the choice follows below.
          <ConflictNames
            names={section.conflictNames}
            count={section.conflictCount}
            data-testid={`backup-restore-differ-${section.id}`}
          />
        )}
        {showConflicts && (
          // The one conflict choice (#8702), as in the older-export import.
          <ConflictChoice
            count={section.conflictCount}
            value={choice.conflicts}
            onChange={(conflicts) => onChange({ conflicts })}
            subject={midSentence(section.label)}
            undoable={undoable}
            testIdBase={`backup-restore-conflicts-${section.id}`}
          />
        )}
        {restorable && !section.supportsMerge && !included && (
          <p className="backup-restore__detail" data-testid={`backup-restore-keep-${section.id}`}>
            {keepCurrentText(section)}
          </p>
        )}
        {restorable &&
          section.notes.map((note) => (
            <p
              key={note}
              className="backup-restore__detail"
              data-testid={`backup-restore-note-${section.id}`}
            >
              {note}
            </p>
          ))}
      </div>
    </li>
  );
}
