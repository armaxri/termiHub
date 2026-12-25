import { rdpTrustList, rdpTrustForget } from "@/services/api";
import {
  TrustedIdentityList,
  type TrustedIdentityListCopy,
  type TrustedIdentityListTestIds,
} from "./TrustedIdentityList";

interface RdpTrustSettingsProps {
  visibleFields?: Set<string>;
}

const RDP_COPY: TrustedIdentityListCopy = {
  heading: "Remembered RDP certificates",
  description:
    "Hosts whose RDP server certificate you chose to trust (“Accept for host”) are remembered " +
    "here. Revoke a single fingerprint or forget a host to be prompted again on the next connect.",
  emptyTitle: "No remembered RDP certificates.",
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
};

/**
 * Settings section to review and revoke remembered RDP server-certificate trust
 * (#1784). Lists each host trusted via the interactive cert-trust prompt (#1767)
 * and lets the user forget a single fingerprint or a whole host, so the next
 * connect to that host prompts again. Rendered by the shared
 * {@link TrustedIdentityList} (#8648), as {@link SshTrustSettings} is. The RDP
 * store records no per-certificate details yet, so its rows have no detail line.
 */
export function RdpTrustSettings({ visibleFields }: RdpTrustSettingsProps) {
  if (visibleFields && !visibleFields.has("rdpTrustedCertificates")) return null;
  return (
    <TrustedIdentityList
      list={rdpTrustList}
      forget={rdpTrustForget}
      copy={RDP_COPY}
      testIds={RDP_TEST_IDS}
    />
  );
}
