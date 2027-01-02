import { t } from "@/i18n/catalog";
import { FingerprintCheckHelp } from "./FingerprintCheckHelp";
import { hostKeyCheckCommand } from "./hostKeyCheckCommand";

/** Props for {@link HostKeyCheckHelp}. */
export interface HostKeyCheckHelpProps {
  /** The presented key's algorithm, e.g. `ssh-ed25519`. */
  keyType: string;
}

/**
 * "How do I check?" under the host-key prompt's fingerprint (#8844): the
 * copyable `ssh-keygen -lf /etc/ssh/ssh_host_<type>_key.pub` command for the
 * presented key type, run on the server, and that the two `SHA256:` strings
 * must match exactly. Closed by default, for first contact and a changed key.
 * Drawn by the shared {@link FingerprintCheckHelp} (#10125).
 */
export function HostKeyCheckHelp({ keyType }: HostKeyCheckHelpProps) {
  return (
    <FingerprintCheckHelp
      run={t("sshHostKey.check.run")}
      command={hostKeyCheckCommand(keyType)}
      compare={t("sshHostKey.check.compare")}
      copyNoun={t("sshHostKey.check.copyNoun")}
      testIdPrefix="ssh-hostkey-check"
    />
  );
}
