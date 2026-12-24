import type React from "react";

/** One service row of Open connections, for {@link problemsFirstKeys}. */
export interface ServiceOrderRow {
  /** The row's React key: the service id. */
  key: string;
  /** A chained companion that sits under the row before it. */
  child: boolean;
  /** It needs a look: an error, a state not known, a wait the user can end. */
  problem: boolean;
}

/**
 * The rows' keys with the ones that need a look first (#8420), as Services
 * lists them: a row with its companions moves as one, and a problem in either
 * moves the pair. Otherwise the rows keep their order.
 */
export function problemsFirstKeys(rows: readonly ServiceOrderRow[]): string[] {
  const units: { problem: boolean; keys: string[] }[] = [];
  for (const row of rows) {
    const last = units[units.length - 1];
    if (row.child && last) {
      last.keys.push(row.key);
      last.problem ||= row.problem;
    } else units.push({ problem: row.problem, keys: [row.key] });
  }
  // Array.prototype.sort is stable: the rest keep their order.
  return units.sort((a, b) => Number(b.problem) - Number(a.problem)).flatMap((unit) => unit.keys);
}

/** `elements` in the order of `keys`; one with an unknown key goes last. */
export function inKeyOrder(
  elements: readonly React.ReactElement[],
  keys: readonly string[]
): React.ReactElement[] {
  const at = (el: React.ReactElement) => {
    const index = el.key === null ? -1 : keys.indexOf(String(el.key));
    return index < 0 ? keys.length : index;
  };
  return [...elements].sort((a, b) => at(a) - at(b));
}
