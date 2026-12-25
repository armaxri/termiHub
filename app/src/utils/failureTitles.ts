import { quoteName } from "./joinWords";

/**
 * Failure toast titles that name a connection or agent (#8558). Every surface
 * that fails to connect, reconnect or stop reconnecting says it in one shape,
 * `Couldn't connect to “prod-db”`, with the name quoted by {@link quoteName}
 * (docs/copy-style.md), so two stacked failures about the same host read the
 * same and a name with spaces stays one name.
 */

/** `Couldn't connect to “name”`, or `Couldn't connect` without a name. */
export function connectFailureTitle(name?: string | null): string {
  const trimmed = name?.trim();
  return trimmed ? `Couldn't connect to ${quoteName(trimmed)}` : "Couldn't connect";
}

/** `Couldn't reconnect to “name”`, or `Couldn't reconnect` without a name. */
export function reconnectFailureTitle(name?: string | null): string {
  const trimmed = name?.trim();
  return trimmed ? `Couldn't reconnect to ${quoteName(trimmed)}` : "Couldn't reconnect";
}

/**
 * A user's name quoted for a title, or `fallback` (unquoted, like "the
 * tunnel") when the thing is gone and has no name to show.
 */
export function quotedOr(name: string | null | undefined, fallback: string): string {
  return name ? quoteName(name) : fallback;
}
