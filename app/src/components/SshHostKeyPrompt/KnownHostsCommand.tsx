import { Copy } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Button, toast } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";

/** Props for {@link KnownHostsCommand}. */
export interface KnownHostsCommandProps {
  /** The `ssh-keygen -R` command for the host. */
  command: string;
}

/**
 * The `ssh-keygen -R` command that removes a stale known_hosts entry by hand
 * (#7819, #8252): monospaced on its own line, never cut, with a copy button
 * beside it. Shown when termiHub could not replace the key itself.
 */
export function KnownHostsCommand({ command }: KnownHostsCommandProps) {
  const noun = t("sshHostKey.knownHosts.copyNoun");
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
      <code className="ssh-hostkey-command__code" data-testid="ssh-known-hosts-replace-command">
        {command}
      </code>
      <Button
        iconOnly
        size="xs"
        variant="ghost"
        aria-label={`Copy ${noun}`}
        data-testid="ssh-known-hosts-replace-command-copy"
        icon={<Copy size={ICON_SIZE.xs} aria-hidden="true" />}
        onClick={() => void copy()}
      />
    </span>
  );
}
