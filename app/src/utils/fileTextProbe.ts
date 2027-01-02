/**
 * The one check that decides how the editor may open a file's bytes (#8661).
 *
 * Every transport (local disk, SFTP, FTP, Docker, agent) hands the editor raw
 * bytes, and this module is the single place that turns them into text:
 *
 * - **Binary** (a NUL byte, or many control bytes, near the start): there is no
 *   text to show. The editor shows a "can't be edited here" pane instead.
 * - **UTF-8** (optionally with a byte order mark): editable. The BOM is
 *   recorded and written back on save ({@link textForDisk}), so a round trip
 *   never changes the file's bytes.
 * - **Text in another encoding** (UTF-16 with a BOM, or bytes that are not
 *   valid UTF-8, read as Windows-1252): shown read-only. Saving it as UTF-8
 *   would rewrite every non-ASCII byte, so the safe choice is to keep the file
 *   untouched rather than guess a lossless re-encoding.
 *
 * It also reports mixed line endings, which the editor normalises once the
 * buffer is edited; the editor warns about that instead of doing it silently.
 */

/** How many leading bytes the binary sniff looks at. */
export const BINARY_SNIFF_BYTES = 8192;

/**
 * Share of control bytes (outside tab, newline, carriage return, form feed,
 * backspace and escape) in the sniffed bytes above which non-UTF-8 content
 * counts as binary rather than text in another encoding.
 */
const BINARY_CONTROL_SHARE = 0.1;

/** The encoding the probe found, as the status bar names it. */
export type FileTextEncoding =
  | "UTF-8"
  | "UTF-8 with BOM"
  | "UTF-16 LE"
  | "UTF-16 BE"
  | "Windows-1252";

/** Which line endings a text uses. */
export type LineEndings = "none" | "LF" | "CRLF" | "mixed";

/** A file the editor can show as text. */
export interface TextFile {
  kind: "text";
  /** The decoded text, without a byte order mark. */
  text: string;
  encoding: FileTextEncoding;
  /** Whether the file starts with a UTF-8 byte order mark, written back on save. */
  bom: boolean;
  /**
   * Whether saving can write the text back byte for byte. `false` for any
   * encoding other than UTF-8: the editor then opens the file read-only.
   */
  editable: boolean;
  lineEndings: LineEndings;
}

/** A file with no text to show. */
export interface BinaryFile {
  kind: "binary";
}

/** What {@link probeFileBytes} found. */
export type ProbedFile = TextFile | BinaryFile;

const UTF8_BOM = [0xef, 0xbb, 0xbf] as const;

/** The character a UTF-8 byte order mark decodes to. */
const BOM_CHAR = "﻿";

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false;
  return prefix.every((b, i) => bytes[i] === b);
}

/** A control byte that does not occur in ordinary text. */
function isBinaryControlByte(b: number): boolean {
  if (b === 0x7f) return true;
  if (b >= 0x20) return false;
  // Tab, newline, vertical tab, form feed, carriage return, backspace, escape.
  return !(
    b === 0x09 ||
    b === 0x0a ||
    b === 0x0b ||
    b === 0x0c ||
    b === 0x0d ||
    b === 0x08 ||
    b === 0x1b
  );
}

/** Whether the leading bytes look like binary content (a NUL, or many control bytes). */
export function looksBinary(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, BINARY_SNIFF_BYTES);
  if (sample.length === 0) return false;
  let control = 0;
  for (const b of sample) {
    if (b === 0x00) return true;
    if (isBinaryControlByte(b)) control += 1;
  }
  return control / sample.length > BINARY_CONTROL_SHARE;
}

/** Which line endings `text` uses: one kind, both, or none. */
export function detectLineEndings(text: string): LineEndings {
  let crlf = 0;
  let lf = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) {
    if (i > 0 && text.charCodeAt(i - 1) === 0x0d) crlf += 1;
    else lf += 1;
    if (crlf > 0 && lf > 0) return "mixed";
  }
  if (crlf > 0) return "CRLF";
  if (lf > 0) return "LF";
  return "none";
}

/**
 * The line ending the editor turns a mixed text into once it is edited: the
 * one most lines use, as Monaco picks it (CRLF only when more than half of the
 * line breaks are CRLF).
 */
export function dominantLineEnding(text: string): "LF" | "CRLF" {
  let crlf = 0;
  let total = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) {
    total += 1;
    if (i > 0 && text.charCodeAt(i - 1) === 0x0d) crlf += 1;
  }
  return crlf > total / 2 ? "CRLF" : "LF";
}

function readOnlyText(text: string, encoding: FileTextEncoding): TextFile {
  return {
    kind: "text",
    text,
    encoding,
    bom: false,
    editable: false,
    lineEndings: detectLineEndings(text),
  };
}

/**
 * Decide how a file's bytes may be opened (see the module docs). The same
 * check runs for local and remote files, before anything reaches the editor.
 */
export function probeFileBytes(bytes: Uint8Array): ProbedFile {
  // UTF-16 text has NUL bytes all over it, so its BOM is checked first.
  if (startsWith(bytes, [0xff, 0xfe])) {
    return readOnlyText(new TextDecoder("utf-16le").decode(bytes.subarray(2)), "UTF-16 LE");
  }
  if (startsWith(bytes, [0xfe, 0xff])) {
    return readOnlyText(new TextDecoder("utf-16be").decode(bytes.subarray(2)), "UTF-16 BE");
  }
  if (looksBinary(bytes)) return { kind: "binary" };
  const bom = startsWith(bytes, UTF8_BOM);
  const body = bom ? bytes.subarray(UTF8_BOM.length) : bytes;
  try {
    // `ignoreBOM` keeps a second, in-text U+FEFF instead of eating it.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
    return {
      kind: "text",
      text,
      encoding: bom ? "UTF-8 with BOM" : "UTF-8",
      bom,
      editable: true,
      lineEndings: detectLineEndings(text),
    };
  } catch {
    // Not UTF-8: text in a legacy single-byte encoding. Windows-1252 maps every
    // byte, so it shows the text faithfully; saving stays off.
    return readOnlyText(new TextDecoder("windows-1252").decode(bytes), "Windows-1252");
  }
}

/**
 * What a UTF-8 copy of a file in another encoding does (#10305): the one
 * sentence the encoding menu and the Save a copy dialog share. A read-only
 * non-UTF-8 file's one way to keep edits is that copy.
 */
export function utf8CopyNote(encoding: string): string {
  return `The copy is written as UTF-8; the original stays in ${encoding}.`;
}

/**
 * The text to write back for an editable file: its byte order mark, if it had
 * one, then the buffer. Both the local and the session write encode a string
 * as UTF-8, so U+FEFF lands on disk as the original `EF BB BF`.
 */
export function textForDisk(text: string, bom: boolean): string {
  return bom && !text.startsWith(BOM_CHAR) ? BOM_CHAR + text : text;
}

/**
 * File name extensions that are binary in practice (images, archives,
 * executables, documents, media). The file browser uses this to keep a
 * double-click on such a file out of the text editor; the editor itself always
 * checks the bytes with {@link probeFileBytes}.
 */
const BINARY_EXTENSIONS = new Set([
  // images
  "png",
  "jpg",
  "jpeg",
  "gif",
  "bmp",
  "ico",
  "icns",
  "webp",
  "tif",
  "tiff",
  "heic",
  "psd",
  // archives and packages
  "zip",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "zst",
  "7z",
  "rar",
  "tar",
  "jar",
  "war",
  "deb",
  "rpm",
  "apk",
  "dmg",
  "iso",
  "img",
  "pkg",
  "msi",
  "whl",
  // executables and libraries
  "exe",
  "dll",
  "so",
  "dylib",
  "o",
  "a",
  "lib",
  "bin",
  "class",
  "pyc",
  "wasm",
  // documents
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "odt",
  "ods",
  "odp",
  // media and fonts
  "mp3",
  "mp4",
  "m4a",
  "mov",
  "avi",
  "mkv",
  "wav",
  "flac",
  "ogg",
  "webm",
  "ttf",
  "otf",
  "woff",
  "woff2",
  // databases
  "db",
  "sqlite",
  "sqlite3",
]);

/** Whether a file name's extension marks it as binary (see {@link BINARY_EXTENSIONS}). */
export function hasBinaryExtension(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return false;
  return BINARY_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}
