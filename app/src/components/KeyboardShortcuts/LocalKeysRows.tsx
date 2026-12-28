import { Fragment } from "react";
import { KeyCap } from "@/components/ui";
import {
  LOCAL_KEY_CONTEXTS,
  formatLocalKeys,
  localKeyKeys,
  type LocalKey,
  type LocalKeyContext,
} from "@/services/localKeys";
import { shortcutMatchesQuery } from "./shortcutSearch";
import { ShortcutRowLabel } from "./ShortcutRowLabel";

/** One key of one widget, as the overlay lists it. */
interface LocalKeyRow {
  context: LocalKeyContext;
  key: LocalKey;
  /** The key caps on the running platform. */
  caps: string[];
}

/**
 * The fixed keys that match the overlay's search: by what they do and where,
 * or by their keys however they are written (#6905). Each combo is matched on
 * its own, so `Ctrl+Shift+← / →` is found by `ctrl shift right`.
 */
export function matchingLocalKeyRows(query: string): LocalKeyRow[] {
  return LOCAL_KEY_CONTEXTS.flatMap((context) =>
    context.keys.map((key) => ({ context, key, caps: formatLocalKeys(localKeyKeys(key)) }))
  ).filter((row) =>
    shortcutMatchesQuery(
      [row.key.action, row.context.label],
      localKeyKeys(row.key).flatMap((combo) => formatLocalKeys([combo])),
      query
    )
  );
}

interface LocalKeysRowsProps {
  /** The rows that match the overlay's search ({@link matchingLocalKeyRows}). */
  rows: LocalKeyRow[];
}

/**
 * The overlay's read-only "In lists and tabs" group (#6597): the keys a focused
 * tab, Services row, tree row, palette … answers to, from the shared table in
 * `localKeys.ts`. They are not bindings, so the group says they cannot be
 * changed. Renders `<tr>`s for the overlay's table, or nothing when no row
 * matches the search.
 */
export function LocalKeysRows({ rows }: LocalKeysRowsProps) {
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
            <ShortcutRowLabel name={key.action} changed={false} scopeHint={context.label} />
          </td>
          <td className="shortcuts-overlay__binding">
            {caps.map((cap) => (
              <span key={cap} className="shortcuts-overlay__key">
                <KeyCap>{cap}</KeyCap>
              </span>
            ))}
          </td>
        </tr>
      ))}
    </Fragment>
  );
}
