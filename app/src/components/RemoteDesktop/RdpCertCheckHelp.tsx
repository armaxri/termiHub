import { FingerprintCheckHelp } from "@/components/SshHostKeyPrompt/FingerprintCheckHelp";
import { t } from "@/i18n/catalog";
import { RDP_CERT_CHECK_COMMAND } from "./rdpCertCheckCommand";

/**
 * "How do I check?" under the RDP certificate prompt's fingerprint (#10125):
 * the copyable PowerShell line that prints the server certificate's SHA-256
 * fingerprint in the prompt's own format, run on the RDP host. The same
 * disclosure as the SSH host-key prompt's ({@link FingerprintCheckHelp}).
 */
export function RdpCertCheckHelp() {
  return (
    <FingerprintCheckHelp
      run={t("rdpCert.check.run")}
      command={RDP_CERT_CHECK_COMMAND}
      compare={t("rdpCert.check.compare")}
      copyNoun={t("rdpCert.check.copyNoun")}
      testIdPrefix="cert-check"
    />
  );
}
