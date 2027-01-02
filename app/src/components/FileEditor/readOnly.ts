/**
 * One rule for a read-only file in the editor (#8664): which way on the tab
 * offers, so the toolbar button and the read-only banner always agree.
 */

/**
 * How a read-only file can still be saved:
 * - `sudo`: a shell can elevate, so the toolbar offers "Save with sudo…".
 * - `elevated`: the session is already elevated; Save writes with sudo.
 * - `copy`: no sudo route (a local file, an SFTP-only host, or a session
 *   backend that reports the file read-only); Save is off, "Save a copy…" is
 *   the way on.
 */
export type ReadOnlyRoute = "sudo" | "elevated" | "copy";

/** What the editor knows about the tab, for {@link readOnlyRoute}. */
export interface ReadOnlyFacts {
  /** The probe or stat result: `false` is read-only. */
  writable: boolean | "unknown";
  /** The tab has the SFTP advanced ops (write probe, sudo write). */
  advanced: boolean;
  /** The connection can run commands, so sudo exists. */
  execCapable: boolean;
  /** The session has already been elevated with sudo. */
  elevated: boolean;
}

/** The way on for a read-only file; `null` when the file is not read-only. */
export function readOnlyRoute(facts: ReadOnlyFacts): ReadOnlyRoute | null {
  if (facts.writable !== false) return null;
  if (facts.advanced && facts.elevated) return "elevated";
  if (facts.advanced && facts.execCapable) return "sudo";
  return "copy";
}

/** Where the file lives, for the banner wording. */
export interface ReadOnlyPlace {
  /** The tab's file is remote. */
  remote: boolean;
  /** The host to name; "the server" when unknown. */
  host: string | null;
  /**
   * The remote session is down (#10302): Save and "Save with sudo…" are off,
   * so the text names only the copy that works now.
   */
  linkDown?: boolean;
}

/**
 * The read-only banner text for `route`: who may not write, then the same way
 * on the toolbar offers.
 */
export function readOnlyBannerText(route: ReadOnlyRoute, place: ReadOnlyPlace): string {
  const who = place.remote ? `your login on ${place.host ?? "the server"}` : "you";
  const base = `This file is read-only for ${who}.`;
  if (place.remote && place.linkDown)
    return `${base} Save a copy on this computer to keep your changes.`;
  switch (route) {
    case "sudo":
      return `${base} Use Save with sudo… or Save a copy… to keep your changes.`;
    case "elevated":
      return `${base} Save writes it with sudo, as root.`;
    case "copy":
      return place.remote
        ? `${base} This connection can't save with sudo, so use Save a copy… to keep your changes.`
        : `${base} Use Save a copy… to keep your changes.`;
  }
}

/** The "Save with sudo…" tooltip. */
export function saveWithSudoTitle(host: string | null): string {
  return `Saves with root privileges on ${host ?? "the server"}`;
}

/**
 * The read-only notice as the shared pane notice shows it (#8665): the
 * heading says what is true ("This file is read-only for you."), the detail
 * how to keep the changes. Together they read as {@link readOnlyBannerText}.
 */
export function readOnlyNotice(
  route: ReadOnlyRoute,
  place: ReadOnlyPlace
): { heading: string; detail: string } {
  const text = readOnlyBannerText(route, place);
  const cut = text.indexOf(". ") + 1;
  return { heading: text.slice(0, cut), detail: text.slice(cut + 1) };
}
