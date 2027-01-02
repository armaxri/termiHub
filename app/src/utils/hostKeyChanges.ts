import type { SshHostKeyPromptPayload } from "@/types/sshHostKey";
import type { RemoteDesktopCertPromptPayload } from "@/types/remoteDesktop";
import { t, tf } from "@/i18n/catalog";

/**
 * What changed about a server's host key, in plain sentences for the
 * changed-key dialog (#5862): the fingerprint always (that is why the
 * dialog is up), and the key type when the previously trusted key's type is
 * known. Empty for first contact.
 *
 * A host that `known_hosts` records only under other key types
 * (`other_key_type`, #7768) gets only the presented type. The dialog's lead
 * already says that keys of a different type are known (#7819), and each
 * recorded key's fingerprint is labelled with its type, so the list repeats
 * neither (#7860).
 *
 * termiHub's trust store keeps fingerprints only, and `known_hosts` keeps no
 * dates, so there is no "first trusted on" to report.
 */
export function hostKeyChanges(
  prompt: Pick<
    SshHostKeyPromptPayload,
    "changed" | "key_type" | "previous_keys" | "other_key_type"
  > &
    Partial<Pick<SshHostKeyPromptPayload, "fingerprint">>
): string[] {
  if (!prompt.changed) return [];
  const all = prompt.previous_keys ?? [];
  // A key termiHub remembers can still be "changed": ~/.ssh/known_hosts
  // records a different one (#7755). Say so instead of "different".
  const remembered = all.some((k) => k.fingerprint === prompt.fingerprint);
  const previous = all.filter((k) => k.fingerprint !== prompt.fingerprint);
  const types = [
    ...new Set(previous.map((k) => k.key_type).filter((t): t is string => Boolean(t))),
  ];
  // known_hosts records the host only under other key types (#7768). When
  // termiHub itself remembers the presented key, the #7755 wording fits better.
  if (prompt.other_key_type && !remembered) {
    return [tf("sshHostKey.otherType.presented", { type: prompt.key_type })];
  }
  const lines = [
    remembered
      ? "termiHub remembers this key, but ~/.ssh/known_hosts records a different key for this host."
      : previous.length > 1
        ? "The fingerprint matches none of the keys trusted before."
        : "The fingerprint is different from the key trusted before.",
  ];
  if (types.length === 0) return lines;
  if (types.length === 1 && types[0] === prompt.key_type) {
    lines.push(`The key type is the same (${prompt.key_type}).`);
  } else {
    lines.push(`The key type changed from ${types.join(", ")} to ${prompt.key_type}.`);
  }
  return lines;
}

/**
 * What changed about an RDP server certificate, for the changed-certificate
 * dialog (#10125), worded as {@link hostKeyChanges} words a host key: the
 * fingerprint, which is why the dialog is up. Empty for first contact.
 * termiHub's RDP trust store keeps fingerprints only, so there is no key type
 * or date to compare.
 */
export function certificateChanges(
  prompt: Pick<RemoteDesktopCertPromptPayload, "changed" | "fingerprint" | "previous_fingerprints">
): string[] {
  if (!prompt.changed) return [];
  const previous = (prompt.previous_fingerprints ?? []).filter((f) => f !== prompt.fingerprint);
  return [t(previous.length > 1 ? "rdpCert.changes.none" : "rdpCert.changes.different")];
}

/**
 * Whether `~/.ssh/known_hosts` holds the record that made this key "changed"
 * (#7819): a previous key from known_hosts (alone or also in termiHub's store),
 * or a host recorded there only under other key types. termiHub checks
 * known_hosts first, so remembering the new key in termiHub does not stop
 * the prompt; "Replace trusted key…" then rewrites that entry after a confirm
 * (#8252).
 */
export function knownHostsHoldsOldKey(
  prompt: Pick<SshHostKeyPromptPayload, "changed" | "previous_keys" | "other_key_type">
): boolean {
  if (!prompt.changed) return false;
  if (prompt.other_key_type) return true;
  return (prompt.previous_keys ?? []).some((k) => k.source === "knownHosts" || k.source === "both");
}

/** Characters a host name may carry without shell quoting. */
const SHELL_SAFE = /^[A-Za-z0-9._:%-]+$/;

/**
 * The OpenSSH command that removes a host's entries from `~/.ssh/known_hosts`
 * (#7819). known_hosts names a host on a non-default port `[host]:port`, so
 * that form is used for any port but 22. A name a shell would expand (the
 * brackets of `[host]:port` are a glob) is single-quoted.
 */
export function knownHostsRemoveCommand(host: string, port: number): string {
  const target = port === 22 ? host : `[${host}]:${port}`;
  // eslint-disable-next-line copy/copy-style -- shell quoting for the command, not copy
  const arg = SHELL_SAFE.test(target) ? target : `'${target.replace(/'/g, `'\\''`)}'`;
  return `ssh-keygen -R ${arg}`;
}
