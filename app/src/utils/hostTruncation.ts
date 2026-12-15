/**
 * One cut for a host name wherever one is shown (#6415, #6413): the SSH
 * chip (`SSH: deploy@build-server….example.com:22`) and the host chip
 * (`build-server….example.com`) used to cut it at different characters. A host
 * is cut at a label boundary, so its whole registrable domain (and its port)
 * stays visible, and the tail never starts with a dot or a space: the dot that
 * ends the head is hidden in the ellipsis.
 */
import type { MiddleTruncationParts } from "./middleTruncation";

/**
 * A host shorter than this is never cut in its middle (#6388): `192.1….20`
 * and `loc…ost` name nothing, while the whole of a short host is cheap.
 */
export const SHORT_HOST_CHARS = 15;

/**
 * Second-level labels that are part of a country's public suffix
 * (`example.co.uk`). A full public-suffix list is not worth its size for a
 * label in the status bar; these cover the common ones.
 */
const SECOND_LEVEL_SUFFIXES = new Set(["ac", "co", "com", "edu", "gov", "net", "or", "org"]);

/** `prefix` (`SSH: user@`), a dotted host, and an optional `:port`, nothing else. */
const PREFIXED_HOST = /^([^\s]*\s)?([^\s@]*@)?((?:[a-z0-9-]+\.)+[a-z0-9-]+)(:\d{1,5})?$/iu;

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u;

/**
 * The name a host is registered under: `example.com` for
 * `build.example.com`, `example.co.uk` for `a.b.example.co.uk`.
 */
export function registrableDomain(host: string): string {
  const labels = host.split(".");
  const last = labels[labels.length - 1] ?? "";
  const second = labels[labels.length - 2] ?? "";
  const keep = last.length === 2 && SECOND_LEVEL_SUFFIXES.has(second.toLowerCase()) ? 3 : 2;
  return labels.slice(-keep).join(".");
}

/**
 * Split a host label (`host`, `user@host:port`, `SSH: user@host:port`) for
 * middle truncation: the head ends with the dot before the registrable domain,
 * the tail is that domain and the port. A short host or an IP address is
 * never cut; only what comes before it may give way. Returns `null` when the
 * text is not a host of that shape (a jump chain, a name without a domain) or
 * there is nothing to cut, so the caller can fall back to the generic cut.
 */
export function splitHostForTruncation(text: string): MiddleTruncationParts | null {
  const match = PREFIXED_HOST.exec(text);
  if (!match) return null;
  const prefix = (match[1] ?? "") + (match[2] ?? "");
  const host = match[3];
  const port = match[4] ?? "";
  const whole = host.length < SHORT_HOST_CHARS || IPV4.test(host);
  const domain = whole ? host : registrableDomain(host);
  const head = prefix + host.slice(0, host.length - domain.length);
  if (!head) return null;
  return { head, tail: domain + port };
}
