/**
 * A path that is not valid UTF-8, as a raw address (#7824), and the text it
 * is shown as. For tests that check a raw address never reaches the user or
 * the log (#7867).
 */
import { encodeBytes, rawAddress } from "@/utils/rawPath";

const enc = new TextEncoder();

/** The raw address of `parts`, each a text piece or a single raw byte. */
export function rawPathOf(...parts: (string | number)[]): string {
  const bytes = parts.flatMap((p) => (typeof p === "number" ? [p] : [...enc.encode(p)]));
  return rawAddress(encodeBytes(Uint8Array.from(bytes)));
}

/** The folder `/tmp/caf\xff/bad\xfe` as a raw address. */
export const RAW_DIR = rawPathOf("/tmp/caf", 0xff, "/bad", 0xfe);

/** How {@link RAW_DIR} is shown: each undecodable byte as U+FFFD. */
export const RAW_DIR_SHOWN = "/tmp/caf�/bad�";

/** The file `notes.txt` inside {@link RAW_DIR}. */
export const RAW_FILE = rawPathOf("/tmp/caf", 0xff, "/bad", 0xfe, "/notes.txt");

/** How {@link RAW_FILE} is shown. */
export const RAW_FILE_SHOWN = `${RAW_DIR_SHOWN}/notes.txt`;
