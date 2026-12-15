/**
 * Wording for what a Log Viewer copy or save covers (#7019).
 */

/** `1 entry` / `N entries`. */
export function entriesNoun(count: number): string {
  return `${count} ${count === 1 ? "entry" : "entries"}`;
}

/**
 * What a copy or save covers (#7019). While a level filter or a search is
 * active only the shown rows leave the app, and every label and toast says so,
 * so a partial log is never attached to a report by mistake.
 */
export interface ExportScope {
  /** A level is off or a search is typed. */
  filtered: boolean;
  /** Rows the copy/save covers. */
  shown: number;
  /** Rows the filters hide. */
  hidden: number;
}

/** The context-menu / toolbar label of the "copy many" action. */
export function copyLabel(scope: ExportScope): string {
  return scope.filtered ? `Copy shown entries (${scope.shown})` : `Copy all (${scope.shown})`;
}

/** The context-menu / toolbar label of the save action. */
export function saveLabel(scope: ExportScope): string {
  return scope.filtered ? `Save shown entries (${scope.shown})…` : `Save all (${scope.shown})…`;
}

/** The toast line saying how much was copied or saved, filtered or not. */
export function scopeDescription(scope: ExportScope): string {
  const covered = entriesNoun(scope.shown);
  return scope.filtered
    ? `${covered} shown; ${scope.hidden} hidden by the current filters were left out.`
    : `${scope.shown === 1 ? covered : `All ${covered}`}.`;
}
