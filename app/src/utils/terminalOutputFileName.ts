/**
 * File names for a terminal's output (#10114): Open in editor names its
 * scratch tab `<tab>.txt`, and Save to file proposes `<tab>-<yyyyMMdd-HHmmss>.txt`,
 * the stamp a session log uses, so saves of one tab never share a name.
 */

/** The tab title as a file-name stem: runs of other characters become "-". */
export function terminalOutputBaseName(tabTitle: string): string {
  const base = tabTitle.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return base || "terminal";
}

const pad = (n: number): string => String(n).padStart(2, "0");

/** The proposed name for saving `tabTitle`'s output at `at` (ms, local time). */
export function terminalOutputFileName(tabTitle: string, at: number): string {
  const d = new Date(at);
  const stamp =
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${terminalOutputBaseName(tabTitle)}-${stamp}.txt`;
}
