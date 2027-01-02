/**
 * Which machine a transfer goes to or comes from (#8806).
 *
 * A transfer row carries only its session id. Two sessions can hold the same
 * remote folder (`/srv/data` on two servers), so the Transfers panel names the
 * host of each row with the label the file browser shows for that session
 * ({@link fileBrowserHost}): `user@host (SFTP)`, `<tab> (agent)`, or the tab
 * title.
 */

import type { TabContent } from "@/types/terminal";
import { fileBrowserHost } from "@/utils/fileBrowserHost";

/** The tab kinds that own a live session a transfer can run on. */
export const SESSION_OWNER_KINDS: ReadonlySet<TabContent["contentType"]> = new Set<
  TabContent["contentType"]
>(["terminal", "file-browser"]);

/**
 * The host label of every live session among `tabs`, keyed by session id. An
 * editor tab shares its terminal's session but is not its owner, so only
 * terminal and file-browser tabs name a session. The first owner wins.
 */
export function transferHostLabels(tabs: Iterable<TabContent>): Map<string, string> {
  const labels = new Map<string, string>();
  for (const tab of tabs) {
    if (!tab.sessionId || labels.has(tab.sessionId)) continue;
    if (!SESSION_OWNER_KINDS.has(tab.contentType)) continue;
    const host = fileBrowserHost("session", tab);
    if (host) labels.set(tab.sessionId, host.label);
  }
  return labels;
}

/**
 * The host the panel header names once for every row (#8806): the label all
 * `hosts` share, or `null` when they differ, when one is unknown, or when there
 * are none. Rows then name their own host.
 */
export function sharedTransferHost(hosts: readonly (string | null)[]): string | null {
  if (hosts.length === 0) return null;
  const [first] = hosts;
  if (!first) return null;
  return hosts.every((h) => h === first) ? first : null;
}

/** The direction arrow's name (#8806): "Upload to Build Box", or "Upload" with no host. */
export function transferDirectionLabel(upload: boolean, host: string | null | undefined): string {
  if (!host) return upload ? "Upload" : "Download";
  return upload ? `Upload to ${host}` : `Download from ${host}`;
}

/** What a failed transfer was doing: the verb of its failure toast. */
export type TransferVerb = "upload" | "download" | "copy";

/**
 * Where a failed transfer's toast says it went (#8810): ` to deploy@build
 * (SFTP)` for an upload, ` from …` for a download, with the label its Transfers
 * row shows, so the title reads `Couldn't upload “x” to deploy@build (SFTP)`.
 * A local copy, or a transfer whose session no open tab owns any more, names no
 * host: the phrase is empty.
 */
export function transferHostPhrase(verb: TransferVerb, host: string | null | undefined): string {
  if (!host || verb === "copy") return "";
  return ` ${verb === "upload" ? "to" : "from"} ${host}`;
}

/**
 * The status-bar transfer summary's tooltip (#8810): `Show transfers`, with the
 * host when every transfer is on one server (`Show transfers with deploy@build
 * (SFTP)`), and how many failed.
 */
export function transferIndicatorTooltip(host: string | null, failed: number): string {
  const base = host ? `Show transfers with ${host}` : "Show transfers";
  return failed > 0 ? `${base} (${failed} failed)` : base;
}
