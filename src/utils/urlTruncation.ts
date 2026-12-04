/**
 * How a URL shown as a name is cut (#6439): it keeps two pieces, its
 * registrable domain and its last path segment, and drops what lies between
 * — the path's middle first, then the subdomains after the first one:
 * `api.staging.example.com/v2/health/readiness` narrows to
 * `api.staging.example.com/…/readiness`, then to `api…example.com/…/readiness`.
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
