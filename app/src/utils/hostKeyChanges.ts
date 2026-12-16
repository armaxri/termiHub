import type { SshHostKeyPromptPayload } from "@/types/sshHostKey";
import { t, tf } from "@/i18n/catalog";

/**
 * What changed about a server's host key, in plain sentences for the
 * changed-key dialog (#5862): the fingerprint always (that is why the
 * dialog is up), and the key type when the previously trusted key's type is
 * known. Empty for first contact.
 *
 * A host that `known_hosts` records only under other key types
 * (`other_key_type`, #7768) is said so, as OpenSSH does: the recorded
 * type(s), then the presented one.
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
    return [
      types.length > 0
        ? tf("sshHostKey.otherType.recorded", { types: types.join(", ") })
        : t("sshHostKey.otherType.recordedUnnamed"),
      tf("sshHostKey.otherType.presented", { type: prompt.key_type }),
    ];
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
