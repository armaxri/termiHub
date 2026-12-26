import { toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import type { HostKeyImportResult } from "@/types/connection";
import { failureListText, failureReasonLine, parseNamedFailure } from "@/utils/failureList";

/** Readable names of the key types a PuTTY or MobaXterm host-key cache holds. */
const KEY_TYPE_NAMES: Readonly<Record<string, string>> = {
  rsa2: "RSA",
  "ssh-rsa": "RSA",
  dss: "DSA",
  "ssh-dss": "DSA",
  "ssh-ed25519": "ED25519",
  "ssh-ed448": "ED448",
  "ecdsa-sha2-nistp256": "ECDSA P-256",
  "ecdsa-sha2-nistp384": "ECDSA P-384",
  "ecdsa-sha2-nistp521": "ECDSA P-521",
};

/**
 * A host key's cache id (`<keytype>@<port>:<host>`, the registry value or ini
 * key name) as the user knows it from the import preview (#9021):
 * `ED25519 key of 203.0.113.5:22`. It reads in a failure list without nested
 * brackets: "ED25519 key of 203.0.113.5:22 (the fingerprint changed)". The host follows the first `:` after the `@`,
 * so an IPv6 address stays whole and is bracketed. An id that is not of that
 * shape is returned unchanged.
 */
export function hostKeyName(id: string): string {
  const match = /^([^@]+)@(\d+):(.+)$/.exec(id.trim());
  if (!match) return id;
  const [, token, port, host] = match;
  const target = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
  return `${KEY_TYPE_NAMES[token.toLowerCase()] ?? token} key of ${target}`;
}

/** The app a host-key import trusts keys from. */
export type HostKeySource = "PuTTY" | "MobaXterm";

/**
 * Surface the outcome of a PuTTY or MobaXterm host-key import (#4852, #6583,
 * #7197): how many keys are trusted now, and one failure toast for the keys
 * that were not, naming each by host, port and key type (#9021) with its
 * reason. Raise it once the dialog closed.
 */
export function reportHostKeys(result: HostKeyImportResult, source: HostKeySource): void {
  const n = result.imported;
  if (n > 0) {
    // toast-policy: off-screen — the trusted host keys are not listed here
    toast.success(
      n === 1
        ? tf("import.hostKeys.trusted.one", { source })
        : tf("import.hostKeys.trusted", { count: n, source })
    );
  }
  const skipped = result.skipped.map((line) => {
    const failure = parseNamedFailure(line);
    return { ...failure, name: hostKeyName(failure.name) };
  });
  if (skipped.length === 0) return;
  const { list, details } = failureListText(skipped);
  toast.failure({
    title:
      skipped.length === 1
        ? t("import.hostKeys.skipped.one")
        : tf("import.hostKeys.skipped", { count: skipped.length }),
    reason: list,
    details,
    testId: "import-host-keys-skipped-toast",
  });
}

/** Surface a host-key import that failed as a whole. Raise it once the dialog closed. */
export function reportHostKeyImportFailed(err: unknown, source: HostKeySource): void {
  toast.failure({
    title: tf("import.hostKeys.failed", { source }),
    reason: failureReasonLine(err),
    testId: "import-host-keys-failed-toast",
  });
}
