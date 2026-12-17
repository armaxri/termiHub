/**
 * Raw addresses: paths that are not valid UTF-8, carried by their bytes
 * (#7824, #7842). The frontend half of `crates/core/src/files/raw_path.rs`.
 *
 * A Unix path is a byte string. When it is not valid UTF-8 the local listing
 * (on the desktop and on an agent) sends its bytes as unpadded base64url in
 * `FileEntry.rawPath`, and the frontend addresses the entry by its *raw
 * address*: {@link RAW_PATH_PREFIX} followed by that encoding. The prefix
 * starts with a NUL, which no real path holds.
 *
 * Browsing into such a folder makes every path below it a raw address too.
 * The helpers here work on the bytes, never on the lossy text: a child of a
 * raw folder is `raw parent bytes + "/" + child bytes`, the parent of a raw
 * path is its bytes up to the last `/`, and a result that is valid UTF-8 is
 * always given as plain text ({@link addressOfBytes}), as the backend does.
 * So one location always has one spelling and a listing's paths compare
 * equal to the ones built here.
 */

/** What a raw address starts with: a NUL, which no real path can hold. */
export const RAW_PATH_PREFIX = "\u0000raw:";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const SLASH = 0x2f;

/** Whether `path` is a raw address. */
export function isRawAddress(path: string): boolean {
  return path.startsWith(RAW_PATH_PREFIX);
}

/** Encode `bytes` as unpadded base64url (RFC 4648 §5). */
export function encodeBytes(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      ALPHABET[n >> 18] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63] + ALPHABET[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += ALPHABET[n >> 18] + ALPHABET[(n >> 12) & 63];
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += ALPHABET[n >> 18] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63];
  }
  return out;
}

/**
 * Decode unpadded base64url, or `null` when `text` is not such an encoding
 * (a stray character, padding, a lone last character or stray bits), as
 * strictly as the backend decodes it.
 */
export function decodeBytes(text: string): Uint8Array | null {
  if (text.length % 4 === 1) return null;
  const values: number[] = [];
  for (const ch of text) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return null;
    values.push(v);
  }
  const out: number[] = [];
  for (let i = 0; i < values.length; i += 4) {
    const chunk = values.slice(i, i + 4);
    const n = chunk.reduce((acc, v, k) => acc | (v << (18 - 6 * k)), 0);
    const bytes = chunk.length - 1;
    // The bits past the last whole byte must be zero (canonical encoding).
    if (bytes < 3 && (n & ((1 << (8 * (3 - bytes))) - 1)) !== 0) return null;
    for (let k = 0; k < bytes; k++) out.push((n >> (16 - 8 * k)) & 0xff);
  }
  return Uint8Array.from(out);
}

/** The raw address of an entry whose `rawPath` is `rawPath`. */
export function rawAddress(rawPath: string): string {
  return `${RAW_PATH_PREFIX}${rawPath}`;
}

/** The bytes a raw address names, or `null` when `path` is not one. */
export function rawBytes(path: string): Uint8Array | null {
  return isRawAddress(path) ? decodeBytes(path.slice(RAW_PATH_PREFIX.length)) : null;
}

const strict = new TextDecoder("utf-8", { fatal: true });
const lossy = new TextDecoder("utf-8");
const encoder = new TextEncoder();

/**
 * The address of a path given as bytes: its text when the bytes are valid
 * UTF-8, else its raw address. The same rule as the backend's
 * `address_of_bytes`.
 */
export function addressOfBytes(bytes: Uint8Array): string {
  try {
    return strict.decode(bytes);
  } catch {
    return rawAddress(encodeBytes(bytes));
  }
}

/** Bytes shown as text, each undecodable sequence as U+FFFD. */
function lossyText(bytes: Uint8Array): string {
  return lossy.decode(bytes);
}

/**
 * How `path` is shown: a raw address as the lossy decode of its bytes, as
 * the listing shows the name; any other path as it is. Display only: never
 * send the result to the backend.
 */
export function displayAddress(path: string): string {
  const bytes = rawBytes(path);
  return bytes ? lossyText(bytes) : path;
}

/** A raw address inside a longer text: the prefix and its base64url. */
const RAW_ADDRESS_IN_TEXT = new RegExp(`${RAW_PATH_PREFIX}[A-Za-z0-9_-]*`, "g");

/**
 * `text` with every raw address in it shown as {@link displayAddress} does,
 * for a message or a log line that interpolates paths (#7867). A malformed
 * one is not decoded but loses its NUL, so no NUL reaches the text. Display
 * only, like {@link displayAddress}.
 */
export function displayAddressesIn(text: string): string {
  if (!text.includes(RAW_PATH_PREFIX)) return text;
  return text.replace(RAW_ADDRESS_IN_TEXT, (address) => {
    const shown = displayAddress(address);
    return shown === address ? address.slice(1) : shown;
  });
}

/** The bytes of any path: a raw address's own, a text path's UTF-8, without trailing `/`. */
export function pathBytes(path: string): Uint8Array {
  return trimTrailingSlashes(rawBytes(path) ?? encoder.encode(path));
}

/** `bytes` without trailing `/`, keeping a lone root `/`. */
function trimTrailingSlashes(bytes: Uint8Array): Uint8Array {
  let end = bytes.length;
  while (end > 1 && bytes[end - 1] === SLASH) end--;
  return bytes.subarray(0, end);
}

/** The last segment of a raw address's bytes (`null` when not one). */
export function rawLastSegment(path: string): Uint8Array | null {
  const bytes = rawBytes(path);
  if (!bytes) return null;
  const trimmed = trimTrailingSlashes(bytes);
  return trimmed.subarray(trimmed.lastIndexOf(SLASH) + 1);
}

/** The parent of a raw address, as an address (`null` when not one). */
export function rawParentDir(path: string): string | null {
  const bytes = rawBytes(path);
  if (!bytes) return null;
  const trimmed = trimTrailingSlashes(bytes);
  const at = trimmed.lastIndexOf(SLASH);
  if (at <= 0) return "/";
  return addressOfBytes(trimmed.subarray(0, at));
}

/** The shown (lossy) name of a raw address's last segment (`null` when not one). */
export function rawBasename(path: string): string | null {
  const segment = rawLastSegment(path);
  return segment ? lossyText(segment) : null;
}

/**
 * Join the folder `dir` (a raw address or a text path) and a name given as
 * bytes, with one `/` between them: the address of the result.
 */
export function joinBytes(dir: string, name: Uint8Array): string {
  const base = trimTrailingSlashes(rawBytes(dir) ?? encoder.encode(dir));
  const sep = base.length > 0 && base[base.length - 1] === SLASH ? [] : [SLASH];
  return addressOfBytes(Uint8Array.from([...base, ...sep, ...name]));
}

/**
 * `path` with the text `suffix` appended to its last name: on the bytes when
 * `path` is a raw address (appending to its base64 text would make it
 * undecodable), as text otherwise.
 */
export function appendToName(path: string, suffix: string): string {
  const bytes = rawBytes(path);
  if (!bytes) return `${path}${suffix}`;
  return addressOfBytes(
    Uint8Array.from([...trimTrailingSlashes(bytes), ...encoder.encode(suffix)])
  );
}

/** Join the raw folder `dir` and the text `name` (`null` when `dir` is not raw). */
export function rawJoin(dir: string, name: string): string | null {
  return isRawAddress(dir) ? joinBytes(dir, encoder.encode(name)) : null;
}

/** One clickable segment of a raw path's breadcrumb. */
export interface RawCrumb {
  /** The segment as shown (lossy). */
  label: string;
  /** The address the segment navigates to. */
  path: string;
}

/**
 * The breadcrumb segments of a raw address: the root `/`, then each segment
 * labelled by its lossy text and addressed by its bytes (`null` when `path`
 * is not a raw address). A prefix that is valid UTF-8 navigates by its text.
 */
export function rawCrumbs(path: string): RawCrumb[] | null {
  const bytes = rawBytes(path);
  if (!bytes) return null;
  const crumbs: RawCrumb[] = [];
  if (bytes[0] === SLASH) crumbs.push({ label: "/", path: "/" });
  let start = 0;
  for (let i = 0; i <= bytes.length; i++) {
    if (i < bytes.length && bytes[i] !== SLASH) continue;
    if (i > start) {
      crumbs.push({
        label: lossyText(bytes.subarray(start, i)),
        path: addressOfBytes(bytes.subarray(0, i)),
      });
    }
    start = i + 1;
  }
  return crumbs;
}

/**
 * The key a name is compared by in a folder: a name that is not valid UTF-8
 * by its bytes (its lossy text would match a sibling whose name really is
 * that text), any other name by itself.
 */
export function entryNameKey(entry: { name: string; path: string }): string {
  const segment = rawLastSegment(entry.path);
  if (!segment) return entry.name;
  const address = addressOfBytes(segment);
  return isRawAddress(address) ? address : entry.name;
}

/**
 * Where `entry` lands in the folder `destDir` under its own name: by the
 * bytes of its name when its path is a raw address, so a copy keeps a name
 * that is not valid UTF-8 and never lands on its lossy twin.
 */
export function joinEntryName(
  destDir: string,
  entry: { name: string; path: string },
  join: (dir: string, name: string) => string
): string {
  const segment = rawLastSegment(entry.path);
  return segment ? joinBytes(destDir, segment) : join(destDir, entry.name);
}

/** U+FFFD, the character a lossy decode puts where bytes are not valid UTF-8. */
export const REPLACEMENT_CHARACTER = "�";

/** How a path the user typed resolves (#7866): to an address, or refused. */
export type TypedPathResolution =
  /** The address to act on: the typed text, or a raw address it spells. */
  | { kind: "path"; path: string }
  /**
   * The text holds U+FFFD outside a raw prefix it keeps: it may stand for a
   * name that is not valid UTF-8 or for a name that really holds U+FFFD, so
   * acting on it could open the lossy twin. Refuse it and say why.
   */
  | { kind: "lossy" };

/**
 * Resolve a path the user typed into a free-text path field (the path bar's
 * editor, the Move to… / Copy to… destination) against the folder `current`
 * it was edited from (#7866). Those fields show a raw address as its lossy
 * text, so the typed text cannot be sent as it is:
 *
 * - When it starts with the shown text of `current` or of one of its raw
 *   ancestors (whole segments), that prefix keeps its bytes and the rest is
 *   joined onto them as text: leaving the shown path unchanged gives `current`,
 *   appending `/sub` gives the raw child.
 * - Otherwise a text holding U+FFFD is refused (`lossy`): it could name a raw
 *   folder or a folder whose name really holds that character (its lossy
 *   twin), and acting on the twin is the mistake #7824 prevents. Such a folder
 *   is still reachable from the listing or the breadcrumbs.
 * - Any other text is returned unchanged; the caller resolves a relative one.
 */
export function resolveTypedPath(typed: string, current: string): TypedPathResolution {
  const rawPrefixes = (rawCrumbs(current) ?? [])
    .filter((crumb) => isRawAddress(crumb.path))
    .reverse();
  for (const { path } of rawPrefixes) {
    const shown = displayAddress(path);
    if (typed !== shown && !typed.startsWith(`${shown}/`)) continue;
    const rest = typed.slice(shown.length).replace(/^\/+|\/+$/g, "");
    if (rest === "") return { kind: "path", path };
    if (rest.includes(REPLACEMENT_CHARACTER)) return { kind: "lossy" };
    return { kind: "path", path: joinBytes(path, encoder.encode(rest)) };
  }
  return typed.includes(REPLACEMENT_CHARACTER) ? { kind: "lossy" } : { kind: "path", path: typed };
}
