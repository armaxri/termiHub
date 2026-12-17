import { useEffect, useState, type ReactNode } from "react";
import { ConfirmDialog, FingerprintText, InlineStatus } from "@/components/ui";
import { sshKnownHostsRemovalPreview, sshKnownHostsRemove } from "@/services/api";
import type { SshKnownHostsRemovalPreview } from "@/types/generated/SshKnownHostsRemovalPreview";
import { t, tf } from "@/i18n/catalog";
import { errorMessage } from "@/utils/errorMessage";

/** Props for {@link KnownHostsRemoveConfirm}. */
export interface KnownHostsRemoveConfirmProps {
  /** Whether the confirmation is open. */
  open: boolean;
  /** The host whose stale entry is removed. */
  host: string;
  /** Its SSH port; known_hosts names a port other than 22 `[host]:port`. */
  port: number;
  /** The key the server presents now. */
  newKeyType: string;
  /** The SHA-256 fingerprint of the key the server presents now. */
  newFingerprint: string;
  /** Close without changing anything. */
  onCancel: () => void;
  /** The old entry is gone: carry on and trust the new key. */
  onRemoved: () => void;
}

/** One labelled row of the confirmation's facts. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ssh-known-hosts-remove__fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The name known_hosts records the host under. */
function entryName(host: string, port: number): string {
  return port === 22 ? host : `[${host}]:${port}`;
}

/**
 * Confirmation before termiHub removes a stale host key from the user's
 * `~/.ssh/known_hosts` (#7819). It names the host (and port), every old key it
 * will remove, the new key, the file and the backup, so nothing is written the
 * user did not see. The backend removes only those keys, saves the file as
 * `known_hosts.old` first and writes it atomically. When the file cannot be
 * read or written the dialog says so in place, with the backend's reason, and
 * nothing is changed; the user can still run `ssh-keygen -R` by hand.
 */
export function KnownHostsRemoveConfirm({
  open,
  host,
  port,
  newKeyType,
  newFingerprint,
  onCancel,
  onRemoved,
}: KnownHostsRemoveConfirmProps) {
  const [preview, setPreview] = useState<SshKnownHostsRemovalPreview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setPreview(null);
    setFailure(null);
    sshKnownHostsRemovalPreview(host, port)
      .then((p) => live && setPreview(p))
      .catch((err: unknown) => live && setFailure(errorMessage(err)));
    return () => {
      live = false;
    };
  }, [open, host, port]);

  const file = preview?.file ?? "~/.ssh/known_hosts";
  const keys = preview?.keys ?? [];
  const readError = preview?.error ?? null;
  const wildcardLines = preview?.wildcard_lines ?? [];

  const remove = async () => {
    setFailure(null);
    try {
      const result = await sshKnownHostsRemove(
        host,
        port,
        keys.map((k) => k.fingerprint)
      );
      if (result.outcome === "failed") {
        setFailure(result.reason);
        return;
      }
      onRemoved();
    } catch (err: unknown) {
      setFailure(errorMessage(err));
    }
  };

  const nothingToRemove = preview !== null && !readError && keys.length === 0;

  return (
    <ConfirmDialog
      open={open}
      variant="warn"
      title={t("sshHostKey.knownHosts.remove.title")}
      message={tf("sshHostKey.knownHosts.remove.message", { host: entryName(host, port), file })}
      confirmLabel={t("sshHostKey.knownHosts.remove.confirm")}
      confirmVariant="danger"
      confirmDisabled={preview === null || readError !== null || keys.length === 0}
      confirmErrorToast={false}
      confirmOnEnter={false}
      onConfirm={remove}
      onCancel={onCancel}
      testIdBase="ssh-known-hosts-remove"
      data-testid="ssh-known-hosts-remove"
    >
      <dl className="ssh-known-hosts-remove__facts">
        <Fact label={t("sshHostKey.knownHosts.remove.host")}>
          <span data-testid="ssh-known-hosts-remove-host">{entryName(host, port)}</span>
        </Fact>
        {keys.map((key, i) => (
          <Fact
            key={key.fingerprint}
            label={tf("sshHostKey.knownHosts.remove.oldKey", { type: key.key_type })}
          >
            <FingerprintText
              value={key.fingerprint}
              testId={`ssh-known-hosts-remove-old${i === 0 ? "" : `-${i}`}`}
            />
          </Fact>
        ))}
        <Fact label={tf("sshHostKey.knownHosts.remove.newKey", { type: newKeyType })}>
          <FingerprintText value={newFingerprint} testId="ssh-known-hosts-remove-new" />
        </Fact>
        <Fact label={t("sshHostKey.knownHosts.remove.file")}>
          <span className="ssh-known-hosts-remove__file" data-testid="ssh-known-hosts-remove-file">
            {file}
          </span>
        </Fact>
      </dl>
      {keys.length > 0 && (
        <p className="ssh-known-hosts-remove__backup" data-testid="ssh-known-hosts-remove-backup">
          {tf("sshHostKey.knownHosts.remove.backup", { file })}
        </p>
      )}
      {nothingToRemove && (
        <InlineStatus
          kind="info"
          message={tf("sshHostKey.knownHosts.remove.nothing", { file })}
          testId="ssh-known-hosts-remove-nothing"
        />
      )}
      {wildcardLines.length > 0 && (
        <InlineStatus
          kind="info"
          message={tf("sshHostKey.knownHosts.remove.wildcard", {
            lines: wildcardLines.join(", "),
          })}
          testId="ssh-known-hosts-remove-wildcard"
        />
      )}
      {(readError ?? failure) && (
        <InlineStatus
          kind="error"
          role="alert"
          message={readError ?? failure}
          detail={t("sshHostKey.knownHosts.remove.manual")}
          testId="ssh-known-hosts-remove-error"
        />
      )}
    </ConfirmDialog>
  );
}
