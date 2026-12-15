/**
 * How a URL shown as a name is cut (#6439): it keeps two pieces, its
 * registrable domain and its last path segment, and drops what lies between
 * — the path's middle first, then the subdomains after the first one:
 * `api.staging.example.com/v2/health/readiness` narrows to
 * `api.staging.example.com/…/readiness`. The host names the server, so it
 * keeps its subdomains while it fits a line of its own (#6503): the path goes
 * to a second line first, and only then the URL narrows to
 * `api…example.com/…/readiness`.
 * The same domain rule as a host label (`splitHostForTruncation`, #6415).
 */
import { registrableDomain, SHORT_HOST_CHARS } from "./hostTruncation";

/** A URL split into the pieces it is cut by. Joined, they are the URL. */
export interface UrlTruncationParts {
  /** The scheme (if shown) and the first label of the host, kept. */
  head: string;
  /** The subdomains between `head` and the domain, dropped last; may be empty. */
  hostMiddle: string;
  /** The registrable domain, its port, and the slash after them, kept. */
  domain: string;
  /** The path between the domain and the last segment, dropped first; may be empty. */
  pathMiddle: string;
  /** The last path segment with its slash (and query), kept; may be empty. */
  last: string;
}

/** `[scheme://]host[:port][/path]`, nothing else. */
const URL_SHAPE =
  /^((?:[a-z][a-z0-9+.-]*:\/\/)?)((?:[a-z0-9-]+\.)+[a-z0-9-]+)(:\d{1,5})?(\/\S*)?$/iu;

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u;

/**
 * Split a URL for cutting (see the module comment), or `null` when it is not a
 * URL with a dotted host, or has nothing to drop (a short host and a path of
 * one segment): such a text is cut like any other name.
 */
export function splitUrlForTruncation(text: string): UrlTruncationParts | null {
  const match = URL_SHAPE.exec(text);
  if (!match) return null;
  const [, scheme, host, port = "", path = ""] = match;
  if (IPV4.test(host)) return null;

  // The host: its first label, the subdomains after it, and its domain.
  const domainName = host.length < SHORT_HOST_CHARS ? host : registrableDomain(host);
  const labels = host
    .slice(0, host.length - domainName.length)
    .split(".")
    .filter(Boolean);
  const head = scheme + (labels.length > 1 ? labels[0] : labels.map((l) => `${l}.`).join(""));
  const hostMiddle = labels.length > 1 ? `.${labels.slice(1).join(".")}.` : "";

  // The path: its last segment (a trailing slash belongs to it) and the rest.
  const lastSlash = path.length > 1 ? path.lastIndexOf("/", path.length - 2) : -1;
  const pathMiddle = lastSlash > 0 ? path.slice(1, lastSlash) : "";
  if (!hostMiddle && !pathMiddle) return null;
  return {
    head,
    hostMiddle,
    domain: `${domainName}${port}${lastSlash > 0 ? "/" : ""}`,
    pathMiddle,
    last: lastSlash > 0 ? path.slice(lastSlash) : path,
  };
}

/** The drawn widths of a URL's pieces ({@link UrlTruncationParts}), in px. */
export interface UrlCutWidths {
  head: number;
  /** The subdomains (`hostMiddle`); 0 when there are none. */
  host: number;
  domain: number;
  /** The path's middle (`pathMiddle`); 0 when there is none. */
  path: number;
  last: number;
  /** The "…" a dropped piece is drawn as. */
  ellipsis: number;
  /** Whether the path may go to a second line (the URL has one). */
  wraps: boolean;
}

/** What a URL drops to fit, and whether its path takes a second line. */
export interface UrlCut {
  dropHost: boolean;
  dropPath: boolean;
  wrap: boolean;
}

/**
 * How a URL is cut to fit `room` px (see the module comment), in order: whole
 * on one line; without the path's middle; the full host on the first line and
 * the path on a second (cut only if it must); without the subdomains too; and
 * last the cut host over the path, each line dropping its middle only if it
 * must.
 */
export function chooseUrlCut(w: UrlCutWidths, room: number): UrlCut {
  const line1 = (dropHost: boolean) =>
    w.head + (w.host ? (dropHost ? w.ellipsis : w.host) : 0) + w.domain;
  const line2 = (dropPath: boolean) => (w.path ? (dropPath ? w.ellipsis : w.path) : 0) + w.last;
  const oneLine = (dropHost: boolean, dropPath: boolean) =>
    line1(dropHost) + line2(dropPath) <= room;
  if (oneLine(false, false)) return { dropHost: false, dropPath: false, wrap: false };
  if (oneLine(false, true)) return { dropHost: false, dropPath: true, wrap: false };
  if (w.wraps && line1(false) <= room) {
    return { dropHost: false, dropPath: line2(false) > room, wrap: true };
  }
  if (oneLine(true, true)) return { dropHost: true, dropPath: true, wrap: false };
  return {
    dropHost: line1(false) > room || !w.wraps,
    dropPath: line2(false) > room,
    wrap: w.wraps,
  };
}
