import { Fragment } from "react";
import { itemMatchesQuery, type ListFilterFields } from "@/hooks/useListFilter";
import {
  LOCAL_KEY_CONTEXTS,
  formatLocalKeys,
  type LocalKey,
  type LocalKeyContext,
} from "@/services/localKeys";

/** One key of one widget, as the overlay lists it. */
interface LocalKeyRow {
  context: LocalKeyContext;
  key: LocalKey;
  /** The key caps on the running platform. */
  caps: string[];
}

/** Searchable text of a row: what it does, where, and its keys. */
const localKeyFields: ListFilterFields<LocalKeyRow> = (row) => [
  row.key.action,
  row.context.label,
  ...row.caps,
  ...row.key.keys,
];

interface LocalKeysRowsProps {
  /** The overlay's search text; rows that do not match are left out. */
  query: string;
}

/**
 * The overlay's read-only "In lists and tabs" group (#6597): the keys a focused
 * tab, Services row, tree row, palette … answers to, from the shared table in
 * `localKeys.ts`. They are not bindings, so the group says they cannot be
 * changed. Renders `<tr>`s for the overlay's table, or nothing when no row
 * matches the search.
 */
export function LocalKeysRows({ query }: LocalKeysRowsProps) {
  const normalized = query.trim();
  const rows = LOCAL_KEY_CONTEXTS.flatMap((context) =>
    context.keys.map((key) => ({ context, key, caps: formatLocalKeys(key.keys) }))
  ).filter((row) => itemMatchesQuery(row, localKeyFields, normalized));
  if (rows.length === 0) return null;

  return (
    <Fragment>
      <tr className="shortcuts-overlay__group-row" data-testid="shortcuts-local-keys-group">
        <td colSpan={2} className="ui-section-label shortcuts-overlay__group-label">
          In lists and tabs
          <span className="shortcuts-overlay__group-note"> · fixed keys, not rebindable</span>
        </td>
      </tr>
      {rows.map(({ context, key, caps }) => (
        <tr key={`${context.id}-${key.id}`} data-testid={`shortcut-local-${context.id}-${key.id}`}>
          <td className="shortcuts-overlay__action">
            {key.action}
            <span className="shortcuts-overlay__scope">{context.label}</span>
          </td>
          <td className="shortcuts-overlay__binding">
            {caps.map((cap) => (
              <span key={cap} className="shortcuts-overlay__key">
                <kbd>{cap}</kbd>
              </span>
            ))}
          </td>
        </tr>
      ))}
    </Fragment>
  );
}
