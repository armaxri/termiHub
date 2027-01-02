import { Disclosure } from "@/components/ui";
import { t } from "@/i18n/catalog";
import { KnownHostsCommand } from "./KnownHostsCommand";
import "./SshHostKeyPrompt.css";

/** Props for {@link FingerprintCheckHelp}. */
export interface FingerprintCheckHelpProps {
  /** Where and how to run the command, e.g. "On the server, run:". */
  run: string;
  /** The copyable command that prints the server's own fingerprint. */
  command: string;
  /** What to compare the command's output with. */
  compare: string;
  /** What the copy button calls the command. */
  copyNoun: string;
  /**
   * Prefix of the `data-testid`s: `<prefix>`, `<prefix>-summary`,
   * `<prefix>-command` and `<prefix>-command-copy`.
   */
  testIdPrefix: string;
}

/**
 * "How do I check?" under a trust prompt's fingerprint (#8844, #10125): a
 * closed disclosure with the copyable command that prints the server's own
 * fingerprint, in the prompt's format, and that the two must match exactly.
 * The SSH host-key prompt ({@link HostKeyCheckHelp}) and the RDP certificate
 * prompt share it, so the help has one look whatever the protocol.
 */
export function FingerprintCheckHelp({
  run,
  command,
  compare,
  copyNoun,
  testIdPrefix,
}: FingerprintCheckHelpProps) {
  return (
    <Disclosure
      className="ssh-hostkey-check"
      summary={t("sshHostKey.check.summary")}
      data-testid={testIdPrefix}
      summaryProps={{ "data-testid": `${testIdPrefix}-summary` }}
    >
      <div className="ssh-hostkey-command ssh-hostkey-check__body">
        <span>{run}</span>
        <KnownHostsCommand
          command={command}
          copyNoun={copyNoun}
          testId={`${testIdPrefix}-command`}
          copyTestId={`${testIdPrefix}-command-copy`}
        />
        <span>{compare}</span>
      </div>
    </Disclosure>
  );
}
