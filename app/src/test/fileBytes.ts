/**
 * Base64 of a text's UTF-8 bytes: what `local_read_file_bytes` and
 * `session_read_file` return over IPC, for editor tests that fake a read.
 */
export function utf8Base64(text: string): string {
  let binary = "";
  for (const b of new TextEncoder().encode(text)) binary += String.fromCharCode(b);
  return btoa(binary);
}
