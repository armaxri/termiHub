import { PickList, PickRow, RadioGroup } from "@/components/ui";
import type { WorkspaceImportChoice, WorkspaceImportEntry } from "@/types/workspace";
import {
  defaultImportChoice,
  importEntryDetails,
  importsWorkspace,
} from "@/services/workspaceImportPlan";
import { quoteName } from "@/utils/joinWords";

/**
 * The body of the Import workspaces confirm (#8954): every workspace of the
 * file with its tabs, the connections it names that are not on this machine and
 * the tabs that will wait for confirmation. A workspace whose name is taken
 * gets a Replace / Keep both / Skip choice. Built from the shared pick-list
 * primitives, like the Import shortcuts preview (#8911).
 */

/** Props for {@link WorkspaceImportPreview}. */
export interface WorkspaceImportPreviewProps {
  /** The dry run's entries, in file order. */
  entries: readonly WorkspaceImportEntry[];
  /** The user's choice per entry, by position. */
  choices: readonly WorkspaceImportChoice[];
  onChoiceChange: (index: number, choice: WorkspaceImportChoice) => void;
}

const CLASH_OPTIONS = [
  { value: "replace", label: "Replace" },
  { value: "keepBoth", label: "Keep both" },
  { value: "skip", label: "Skip" },
] as const;

/** The radio options of a clash row, with test ids. */
function clashOptions(index: number) {
  return CLASH_OPTIONS.map((option) => ({
    ...option,
    "data-testid": `workspace-import-choice-${index}-${option.value}`,
  }));
}

/** The status line of a clash row: what each choice does. */
function clashMessage(entry: WorkspaceImportEntry, choice: WorkspaceImportChoice): string {
  const taken = `A workspace named ${quoteName(entry.name)} is already here.`;
  if (choice === "replace") return `${taken} Replace overwrites it.`;
  if (choice === "keepBoth") return `${taken} The import is added beside it under a new name.`;
  return `${taken} Skipped unless you pick Replace or Keep both.`;
}

export function WorkspaceImportPreview({
  entries,
  choices,
  onChoiceChange,
}: WorkspaceImportPreviewProps) {
  return (
    <PickList data-testid="workspace-import-preview">
      {entries.map((entry, index) => {
        const choice = choices[index] ?? defaultImportChoice(entry);
        const id = `workspace-import-pick-${index}`;
        return (
          <PickRow
            // File order is the identity: two entries may share a name.
            key={index}
            id={id}
            checked={importsWorkspace(choice)}
            onCheckedChange={(checked) =>
              onChoiceChange(index, checked ? (entry.clash ? "keepBoth" : "import") : "skip")
            }
            name={entry.name}
            details={importEntryDetails(entry)}
            status={
              entry.clash
                ? {
                    kind: "warning",
                    message: clashMessage(entry, choice),
                    testId: `workspace-import-clash-${index}`,
                  }
                : undefined
            }
            checkboxTestId={id}
            data-testid={`workspace-import-row-${index}`}
          >
            {entry.clash && (
              <RadioGroup
                value={choice === "import" ? "skip" : choice}
                onValueChange={(value) => onChoiceChange(index, value as WorkspaceImportChoice)}
                options={clashOptions(index)}
                orientation="horizontal"
                aria-label={`What to do with ${quoteName(entry.name)}`}
              />
            )}
          </PickRow>
        );
      })}
    </PickList>
  );
}
