import { sshTrustList, sshTrustForget, sshTrustRestore, type SshTrustedHost } from "@/services/api";
import { formatCalendarDate } from "@/utils/formatters";
import {
  TrustedIdentityList,
  TRUST_LIST_FILTER_THRESHOLD,
  type TrustedIdentityListCopy,
  type TrustedIdentityListTestIds,
} from "./TrustedIdentityList";
import { settingAnchor } from "./settingsAnchors";

interface SshTrustSettingsProps {
  visibleFields?: Set<string>;
}

/** Above this many hosts the list gets a filter field (#6968). */
export const SSH_TRUST_FILTER_THRESHOLD = TRUST_LIST_FILTER_THRESHOLD;

/** One line of key details, e.g. "ssh-ed25519 · trusted on Dec 8, 2026". */
export function trustedKeyDetailText(
  keyType: string | null | undefined,
  addedAt: string | null | undefined
): string {
  const date = formatCalendarDate(addedAt);
  return [keyType ?? "", date ? `trusted on ${date}` : ""].filter(Boolean).join(" · ");
}

/** The key type and the date a remembered key was trusted, when recorded. */
function keyDetail(host: SshTrustedHost, fingerprint: string): string | undefined {
  // `keys` is absent from an older backend; the list still renders.
  const key = host.keys?.find((k) => k.fingerprint === fingerprint);
  return trustedKeyDetailText(key?.key_type, key?.added_at) || undefined;
}

/** Undo of a forget (#10126): the keys back, with the details they were listed with. */
function restore(host: SshTrustedHost, fingerprints: string[]): Promise<boolean> {
  return sshTrustRestore(
    host.host,
    fingerprints.map(
      (fingerprint) =>
        host.keys?.find((k) => k.fingerprint === fingerprint) ?? {
          fingerprint,
          key_type: null,
          added_at: null,
        }
    )
  );
}

const SSH_COPY: TrustedIdentityListCopy = {
  heading: "Remembered SSH host keys",
  description: (
    <>
      Hosts whose SSH host key you chose to trust (&ldquo;Accept for host&rdquo;) are remembered
      here. Forget a key or a whole host to be asked again on the next connect. Forgetting
      doesn&rsquo;t block a key: to refuse one, mark it <code>@revoked</code> in{" "}
      <code>~/.ssh/known_hosts</code>.
    </>
  ),
  note: (
    <>
      Keys in your <code>~/.ssh/known_hosts</code> and the system-wide <code>ssh_known_hosts</code>{" "}
      are trusted too and are not listed here; forgetting a key here changes only termiHub&rsquo;s
      own list. When a changed key&rsquo;s old copy is in your <code>~/.ssh/known_hosts</code>, the
      host-key prompt offers to replace it in that file after you confirm.
    </>
  ),
  emptyTitle: "No remembered SSH host keys yet",
  emptyHint:
    "Hosts you trust on first connect are listed here; hosts in ~/.ssh/known_hosts are trusted without being listed.",
  itemNoun: "host key",
  listNoun: "remembered SSH host keys",
  logCategory: "ssh_trust_settings",
};

const SSH_TEST_IDS: TrustedIdentityListTestIds = {
  sectionTestId: "settings-ssh-trust",
  noteTestId: "ssh-trust-known-hosts-note",
  filterTestId: "ssh-trust-filter",
  emptyTestId: "ssh-trust-empty",
  noMatchTestId: "ssh-trust-no-match",
  hostTestId: "ssh-trust-host",
  fingerprintTestId: "ssh-trust-fingerprint",
  glyphTestId: "ssh-trust-fingerprint-glyph",
  detailTestId: "ssh-trust-key-detail",
  copyTestId: "ssh-trust-fingerprint-copy",
  forgetToastTestId: "ssh-trust-forget-toast",
};

/**
 * Settings section to review and forget remembered SSH host-key trust (#1968).
 * Lists each host trusted via the interactive host-key trust prompt (#1959) and
 * lets the user forget a single fingerprint or a whole host, so the next connect
 * to that host prompts again. Rendered by the shared {@link TrustedIdentityList}
 * (#8648), as {@link RdpTrustSettings} is.
 */
export function SshTrustSettings({ visibleFields }: SshTrustSettingsProps) {
  if (visibleFields && !visibleFields.has("sshTrustedHostKeys")) return null;
  return (
    <TrustedIdentityList
      list={sshTrustList}
      forget={sshTrustForget}
      restore={restore}
      keyDetail={keyDetail}
      copy={SSH_COPY}
      testIds={SSH_TEST_IDS}
      anchor={settingAnchor("sshTrustedHostKeys")}
    />
  );
}
