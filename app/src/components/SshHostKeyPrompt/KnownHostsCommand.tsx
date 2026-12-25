import { Copy } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Button, toast } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";

/** Props for {@link KnownHostsCommand}. */
export interface KnownHostsCommandProps {
  /** The `ssh-keygen -R` command for the host. */
  command: string;
  /**
   * What the copy button calls the command (#8844). Defaults to "ssh-keygen
   * command".
   */
  copyNoun?: string;
  /** `data-testid` of the command. */
  testId?: string;
  /** `data-testid` of the copy button. */
  copyTestId?: string;
}

/**
 * The `ssh-keygen -R` command that removes a stale known_hosts entry by hand
 * (#7819, #8252): monospaced on its own line, never cut, with a copy button
 * beside it. Shown when termiHub could not replace the key itself. The host-key
 * prompt's "How do I check?" shows its `ssh-keygen -lf` command with it too
 * (#8844), so a copyable command has one look.
 */
export function KnownHostsCommand({
  command,
  copyNoun,
  testId = "ssh-known-hosts-replace-command",
  copyTestId = "ssh-known-hosts-replace-command-copy",
}: KnownHostsCommandProps) {
  const noun = copyNoun ?? t("sshHostKey.knownHosts.copyNoun");
  const copy = () =>
    writeClipboard(command)
      .then(() => {
        // toast-policy: no-in-place-surface — the command is on the clipboard
        toast.success(`Copied ${noun} to clipboard`);
      })
      .catch((err: unknown) => {
        toast.failure({ title: `Couldn't copy ${noun}`, reason: err });
      });
  return (
    <span className="ssh-hostkey-command__row">
      <code className="ssh-hostkey-command__code" data-testid={testId}>
        {command}
      </code>
      <Button
        iconOnly
        size="xs"
        variant="ghost"
        aria-label={`Copy ${noun}`}
        data-testid={copyTestId}
        icon={<Copy size={ICON_SIZE.xs} aria-hidden="true" />}
        onClick={() => void copy()}
      />
    </span>
  );
}
