import { rdpTrustList, rdpTrustForget, rdpTrustRestore, type RdpTrustedHost } from "@/services/api";
import { trustedKeyDetailText } from "./SshTrustSettings";
import {
  TrustedIdentityList,
  type TrustedIdentityListCopy,
  type TrustedIdentityListTestIds,
} from "./TrustedIdentityList";
import { settingAnchor } from "./settingsAnchors";

interface RdpTrustSettingsProps {
  visibleFields?: Set<string>;
}

/**
 * The certificate subject and the date a remembered certificate was trusted,
 * when recorded (#8656). The same detail line as the SSH list, with the
 * subject where SSH shows the key type. A certificate trusted before the
 * details were recorded has no line.
 */
function keyDetail(host: RdpTrustedHost, fingerprint: string): string | undefined {
  // `keys` is absent from an older backend; the list still renders.
  const key = host.keys?.find((k) => k.fingerprint === fingerprint);
  return trustedKeyDetailText(key?.subject, key?.added_at) || undefined;
}

/** Undo of a forget (#10126): the certificates back, with their listed details. */
function restore(host: RdpTrustedHost, fingerprints: string[]): Promise<boolean> {
  return rdpTrustRestore(
    host.host,
    fingerprints.map(
      (fingerprint) =>
        host.keys?.find((k) => k.fingerprint === fingerprint) ?? {
          fingerprint,
          subject: null,
          added_at: null,
        }
    )
  );
}

const RDP_COPY: TrustedIdentityListCopy = {
  heading: "Remembered RDP certificates",
  description:
    "Hosts whose RDP server certificate you chose to trust (“Accept for host”) are remembered " +
    "here. Forget a certificate or a whole host to be asked again on the next connect.",
  emptyTitle: "No remembered RDP certificates yet",
  emptyHint: "Certificates you trust on first connect are listed here.",
  itemNoun: "certificate",
  listNoun: "remembered RDP certificates",
  logCategory: "rdp_trust_settings",
};

const RDP_TEST_IDS: TrustedIdentityListTestIds = {
  sectionTestId: "settings-rdp-trust",
  filterTestId: "rdp-trust-filter",
  emptyTestId: "rdp-trust-empty",
  noMatchTestId: "rdp-trust-no-match",
  hostTestId: "rdp-trust-host",
  fingerprintTestId: "rdp-trust-fingerprint",
  glyphTestId: "rdp-trust-fingerprint-glyph",
  detailTestId: "rdp-trust-key-detail",
  copyTestId: "rdp-trust-fingerprint-copy",
  forgetToastTestId: "rdp-trust-forget-toast",
};

/**
 * Settings section to review and forget remembered RDP server-certificate trust
 * (#1784). Lists each host trusted via the interactive cert-trust prompt (#1767)
 * and lets the user forget a single fingerprint or a whole host, so the next
 * connect to that host prompts again. Rendered by the shared
 * {@link TrustedIdentityList} (#8648), as {@link SshTrustSettings} is. Each
 * certificate's detail line shows its subject and the date it was trusted, when
 * the store recorded them (#8656).
 */
export function RdpTrustSettings({ visibleFields }: RdpTrustSettingsProps) {
  if (visibleFields && !visibleFields.has("rdpTrustedCertificates")) return null;
  return (
    <TrustedIdentityList
      list={rdpTrustList}
      forget={rdpTrustForget}
      restore={restore}
      keyDetail={keyDetail}
      copy={RDP_COPY}
      testIds={RDP_TEST_IDS}
      anchor={settingAnchor("rdpTrustedCertificates")}
    />
  );
}
