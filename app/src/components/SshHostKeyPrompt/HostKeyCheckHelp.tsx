import { Disclosure } from "@/components/ui";
import { t } from "@/i18n/catalog";
import { KnownHostsCommand } from "./KnownHostsCommand";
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
 */
export function HostKeyCheckHelp({ keyType }: HostKeyCheckHelpProps) {
  return (
    <Disclosure
      className="ssh-hostkey-check"
      summary={t("sshHostKey.check.summary")}
      data-testid="ssh-hostkey-check"
      summaryProps={{ "data-testid": "ssh-hostkey-check-summary" }}
    >
      <div className="ssh-hostkey-command ssh-hostkey-check__body">
        <span>{t("sshHostKey.check.run")}</span>
        <KnownHostsCommand
          command={hostKeyCheckCommand(keyType)}
          copyNoun={t("sshHostKey.check.copyNoun")}
          testId="ssh-hostkey-check-command"
          copyTestId="ssh-hostkey-check-command-copy"
        />
        <span>{t("sshHostKey.check.compare")}</span>
      </div>
    </Disclosure>
  );
}
