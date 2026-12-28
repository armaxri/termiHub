import type { ConfigFileStatus } from "@/types/connection";

/** One data file offered by the config migration dialog (#9837). */
export interface MigrationRow {
  /** The file name, e.g. `connections.json`. */
  name: string;
  /** What the file holds, e.g. "Connections". */
  label: string;
  /** The file exists where it is copied from, so it can be picked. */
  available: boolean;
  /** The file already exists where it is copied to and will be replaced. */
  replaces: boolean;
}

/**
 * The rows of a migration from `from` to `to`, both listings of the one data
 * file list ({@link listConfigFiles}). Export copies from this app's folder to
 * the chosen one, Import the other way round, so both use this mapping: a file
 * can be picked when it exists where it is copied from, and a file already at
 * the other end is marked "will be replaced", never "not found" (#9837).
 */
export function migrationRows(from: ConfigFileStatus[], to: ConfigFileStatus[]): MigrationRow[] {
  const atTarget = new Set(to.filter((f) => f.present).map((f) => f.name));
  return from.map((f) => ({
    name: f.name,
    label: f.label,
    available: f.present,
    replaces: atTarget.has(f.name),
  }));
}

/**
 * A short list of names in plain words: "Connections", "Connections and
 * Settings", "Connections, Settings and 4 more".
 */
export function summarizeLabels(labels: string[], shown = 2): string {
  if (labels.length === 0) return "nothing";
  if (labels.length === 1) return labels[0];
  if (labels.length <= shown + 1) {
    return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
  }
  return `${labels.slice(0, shown).join(", ")} and ${labels.length - shown} more`;
}

/** The labels of `names`, in the order of `rows`. */
export function labelsOf(rows: MigrationRow[], names: Iterable<string>): string[] {
  const chosen = new Set(names);
  return rows.filter((r) => chosen.has(r.name)).map((r) => r.label);
}
