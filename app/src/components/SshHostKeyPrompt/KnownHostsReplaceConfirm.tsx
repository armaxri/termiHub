import { useEffect, useState, type ReactNode } from "react";
import { ConfirmDialog, FingerprintFact, InlineStatus } from "@/components/ui";
import { sshKnownHostsReplacePreview, sshKnownHostsReplace } from "@/services/api";
import type { SshKnownHostsReplacePreview } from "@/types/generated/SshKnownHostsReplacePreview";
import { t, tf } from "@/i18n/catalog";
import { errorMessage } from "@/utils/errorMessage";
import { knownHostsRemoveCommand } from "@/utils/hostKeyChanges";
import { KnownHostsCommand } from "./KnownHostsCommand";

/** Props for {@link KnownHostsReplaceConfirm}. */
export interface KnownHostsReplaceConfirmProps {
  /** Whether the confirmation is open. */
  open: boolean;
  /** The pending host-key prompt whose presented key is written. */
  promptId: string;
  /** The host whose stale entry is replaced. */
  host: string;
  /** Its SSH port; known_hosts names a port other than 22 `[host]:port`. */
  port: number;
  /** The key the server presents now. */
  newKeyType: string;
  /** The SHA-256 fingerprint of the key the server presents now. */
  newFingerprint: string;
  /** Close without changing anything. */
  onCancel: () => void;
  /** known_hosts now holds the new key: carry on and trust it. */
  onReplaced: () => void;
}

/** One labelled row of the confirmation's facts. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ssh-known-hosts-replace__fact">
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
 * Confirmation before "Replace trusted key" rewrites a stale host key in the
 * user's `~/.ssh/known_hosts` (#7819, #8252). It names the host (and port),
 * every old key it replaces, the new key, the file and the backup, so nothing
 * is written the user did not see. The backend writes exactly the key the
 * pending prompt asks about, only over those keys, saves the file as
 * `known_hosts.old` first and writes it atomically.
 *
 * An `@revoked` line for the host blocks the replace: the dialog says which
 * line and that termiHub never changes a revoked entry. When the file cannot
 * be read or written, the dialog says why in place, nothing is changed, and
 * the copyable `ssh-keygen -R` command is the way out.
 */
export function KnownHostsReplaceConfirm({
  open,
  promptId,
  host,
  port,
  newKeyType,
  newFingerprint,
  onCancel,
  onReplaced,
}: KnownHostsReplaceConfirmProps) {
  const [preview, setPreview] = useState<SshKnownHostsReplacePreview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setPreview(null);
    setFailure(null);
    sshKnownHostsReplacePreview(host, port)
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
  const revokedLines = preview?.revoked_lines ?? [];
  const revoked = revokedLines.length > 0;

  // A failure is shown in place, with the fallback command; throwing it on
  // keeps the confirm button from flashing success (no toast: the dialog says
  // it).
  const replace = async () => {
    setFailure(null);
    let reason: string;
    try {
      const result = await sshKnownHostsReplace(
        promptId,
        keys.map((k) => k.fingerprint)
      );
      if (result.outcome === "replaced") {
        onReplaced();
        return;
      }
      reason =
        result.outcome === "failed"
          ? result.reason
          : tf("sshHostKey.knownHosts.replace.nothing", { file });
    } catch (err: unknown) {
      reason = errorMessage(err);
    }
    setFailure(reason);
    throw new Error(reason);
  };

  const nothingToReplace = preview !== null && !readError && keys.length === 0;
  const problem = readError ?? failure;

  return (
    <ConfirmDialog
      open={open}
      variant="warn"
      title={t("sshHostKey.knownHosts.replace.title")}
      message={tf("sshHostKey.knownHosts.replace.message", { host: entryName(host, port), file })}
      confirmLabel={t("sshHostKey.knownHosts.replace.confirm")}
      confirmVariant="danger"
      confirmDisabled={preview === null || readError !== null || keys.length === 0 || revoked}
      confirmErrorToast={false}
      confirmOnEnter={false}
      onConfirm={replace}
      onCancel={onCancel}
      testIdBase="ssh-known-hosts-replace"
      data-testid="ssh-known-hosts-replace"
    >
      <dl className="ssh-known-hosts-replace__facts">
        <Fact label={t("sshHostKey.knownHosts.replace.host")}>
          <span data-testid="ssh-known-hosts-replace-host">{entryName(host, port)}</span>
        </Fact>
        {/* The same fingerprint facts as the changed-key prompt one step
            before (#9320): glyph, full value and copy, so the shape the user
            just compared is still there when they confirm the write. */}
        {keys.map((key, i) => {
          const testId = `ssh-known-hosts-replace-old${i === 0 ? "" : `-${i}`}`;
          return (
            <FingerprintFact
              key={key.fingerprint}
              label={tf("sshHostKey.knownHosts.replace.oldKey", { type: key.key_type })}
              value={key.fingerprint}
              copyNoun={t("sshHostKey.knownHosts.replace.oldCopyNoun")}
              fingerprintTestId={testId}
              glyphTestId={`${testId}-glyph`}
              copyTestId={`${testId}-copy`}
            />
          );
        })}
        <FingerprintFact
          label={tf("sshHostKey.knownHosts.replace.newKey", { type: newKeyType })}
          value={newFingerprint}
          copyNoun={t("sshHostKey.knownHosts.replace.newCopyNoun")}
          fingerprintTestId="ssh-known-hosts-replace-new"
          glyphTestId="ssh-known-hosts-replace-new-glyph"
          copyTestId="ssh-known-hosts-replace-new-copy"
        />
        <Fact label={t("sshHostKey.knownHosts.replace.file")}>
          <span
            className="ssh-known-hosts-replace__file"
            data-testid="ssh-known-hosts-replace-file"
          >
            {file}
          </span>
        </Fact>
      </dl>
      {keys.length > 0 && !revoked && (
        <p className="ssh-known-hosts-replace__backup" data-testid="ssh-known-hosts-replace-backup">
          {tf("sshHostKey.knownHosts.replace.backup", { file })}
        </p>
      )}
      {nothingToReplace && (
        <InlineStatus
          kind="info"
          message={tf("sshHostKey.knownHosts.replace.nothing", { file })}
          testId="ssh-known-hosts-replace-nothing"
        />
      )}
      {wildcardLines.length > 0 && (
        <InlineStatus
          kind="info"
          message={tf("sshHostKey.knownHosts.replace.wildcard", {
            lines: wildcardLines.join(", "),
          })}
          testId="ssh-known-hosts-replace-wildcard"
        />
      )}
      {revoked && (
        <InlineStatus
          kind="error"
          role="alert"
          message={tf("sshHostKey.knownHosts.replace.revoked", {
            lines: revokedLines.join(", "),
            file,
          })}
          testId="ssh-known-hosts-replace-revoked"
        />
      )}
      {problem && (
        <div className="ssh-hostkey-command" data-testid="ssh-known-hosts-replace-fallback">
          <InlineStatus
            kind="error"
            role="alert"
            message={problem}
            detail={t("sshHostKey.knownHosts.replace.manual")}
            testId="ssh-known-hosts-replace-error"
          />
          <KnownHostsCommand command={knownHostsRemoveCommand(host, port)} />
        </div>
      )}
    </ConfirmDialog>
  );
}
