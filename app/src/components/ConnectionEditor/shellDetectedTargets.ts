import type { DetectedTargetSource } from "@/components/DynamicForm/SchemaTargetField";
import type { SettingsSchema } from "@/types/schema";
import {
  isShellKind,
  shellDisplayName,
  shellFieldText,
  shellValueFromText,
} from "@/utils/shellLabels";
import { tf } from "@/i18n/catalog";
import { LOCAL_SHELL_KEY } from "./localShellSchema";

/** Props for {@link localShellDetectedTarget}. */
export interface LocalShellTargetOptions {
  /** The labelled schema the picker lists (see `labelLocalShellSchema`). */
  schema: SettingsSchema | undefined;
  /** The shell to mark "default" (see `localShellDefault`). */
  defaultValue: string | undefined;
  /** Detect again. Absent on an agent's form, which this computer cannot rescan. */
  onRefresh?: () => Promise<void>;
  /** Where the shells were detected: this computer, or a remote agent. */
  host: "local" | "agent";
}

/** The detected shells with their binaries (`zsh` → `/bin/zsh`). */
function shellPrograms(schema: SettingsSchema | undefined): Map<string, string | undefined> {
  const field = schema?.groups.flatMap((g) => g.fields).find((f) => f.key === LOCAL_SHELL_KEY);
  const ft = field?.fieldType;
  const options = ft && (ft.type === "select" || ft.type === "combobox") ? ft.options : [];
  return new Map(options.map((o) => [o.value, o.description ?? undefined]));
}

/** "Fish is not installed on this computer." — said of a shell kind the list lacks. */
export function shellNotInstalledText(kind: string, host: "local" | "agent"): string {
  const name = shellDisplayName(kind);
  return host === "local"
    ? `${name} is not installed on this computer.`
    : `${name} is not installed on this agent.`;
}

/**
 * The local shell's Shell as a detected-target picker (#9582): the detected
 * shells, the default marked, Refresh where this computer can rescan, "N
 * shells found", the program a picked shell runs, and a shell kind that is
 * not installed said as such. Any other typed text is a custom shell's path.
 *
 * The field names a shell as the list does (its display name, the kind stored) and
 * an empty field means the marked default, as Docker's does (#9654).
 */
export function localShellDetectedTarget({
  schema,
  defaultValue,
  onRefresh,
  host,
}: LocalShellTargetOptions): DetectedTargetSource {
  const programs = shellPrograms(schema);
  return {
    key: LOCAL_SHELL_KEY,
    onRefresh,
    // Shells are rarely installed while the editor is open: Refresh on demand.
    refreshOnShow: false,
    refreshLabel: "Refresh shell list",
    toggleLabel: "Show detected shells",
    countText: (count) => (count === 1 ? "1 shell found" : `${count} shells found`),
    emptyText: "No shells found. Type the path of a shell program.",
    defaultValue,
    emptyMeansDefault: true,
    formatValue: shellFieldText,
    parseValue: shellValueFromText,
    note: (value) => {
      const program = programs.get(value);
      return program ? `Runs ${program}` : undefined;
    },
    // A typed path is checked on its own (#9502); only a missing kind is "not listed".
    isListed: (value) => programs.has(value) || !isShellKind(value),
    unlistedHint: (value) => shellNotInstalledText(value, host),
  };
}

/**
 * The Docker shell as the same picker (#9582): the common shells as
 * suggestions, Auto (empty: bash when the container has it, else sh) marked
 * "default", any other shell typed. Nothing is detected, so no status line
 * and no Refresh. Empty means the default, the same rule as the local shell
 * (#9654); its placeholder is the schema's "Blank: Auto (…)".
 */
export function dockerShellTarget(): DetectedTargetSource {
  return {
    key: "shell",
    toggleLabel: tf("combobox.showSuggestions", { label: "Shell" }),
    defaultValue: "",
    emptyMeansDefault: true,
  };
}
