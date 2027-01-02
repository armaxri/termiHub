import { useRef, useState } from "react";
import { Modal, Button, InlineStatus, SecretField } from "@/components/ui";
import {
  CopyPublicKeyButton,
  CopyPublicKeyResult,
  useCopyPublicKey,
} from "@/components/CopyPublicKey";
import { cancelConnecting, installSshPublicKey } from "@/services/api";
import { newId } from "@/services/transport/ids";
import { CommandBlock, ConnectErrorDetails } from "@/components/Terminal/ConnectFailure";
import type { TestFailure } from "@/components/ConnectionEditor/testResultCopy";
import { withLoggedFallback } from "@/utils/loggedFallback";
import {
  formPassword,
  installBlocker,
  installFailureFor,
  installResultFor,
  type InstallResult,
  installTargetLabel,
  jumpHostCount,
  type SshKeyInstallTarget,
} from "./sshKeyInstall";
import "@/components/Settings/CredentialVault.css";
import "./SshKeyActions.css";

/** Props for {@link InstallSshKeyDialog}. */
export interface InstallSshKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The private key whose public half is installed. */
  keyPath: string;
  /** The connection to install it for. */
  target: SshKeyInstallTarget;
  /**
   * Reconnect the tab the dialog was opened from (#10127): after an install
   * its Close becomes Reconnect. Omitted in the connection editor.
   */
  onReconnect?: () => void;
}

/**
 * "Install on server…" (#7076): the in-app `ssh-copy-id`. Asks for the
 * server password, connects once and appends the key's public half to
 * `~/.ssh/authorized_keys` there. The password is used for this connect only
 * and never saved. After an install it offers to switch the connection to the
 * key when it does not use it yet.
 */
export function InstallSshKeyDialog({
  open,
  onOpenChange,
  keyPath,
  target,
  onReconnect,
}: InstallSshKeyDialogProps) {
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [error, setError] = useState<TestFailure | null>(null);
  const [result, setResult] = useState<InstallResult | null>(null);
  const copy = useCopyPublicKey({ keyPath });
  const [switched, setSwitched] = useState(false);
  const connectIdRef = useRef<string | null>(null);

  const where = installTargetLabel(target.settings);
  const hops = jumpHostCount(target.settings);
  const blocker = installBlocker(target.settings);

  // Fresh on every closed -> open edge; a typed password is never kept. Reset
  // during render (not in an effect) so the settings are read once per open,
  // like the key path, without a stale frame of the previous open's state.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setPassword(formPassword(target.settings));
      setPasswordError(null);
      setError(null);
      setResult(null);
      copy.reset();
      setSwitched(false);
    }
  }

  /** Runs the install; `false` when it failed and the dialog already says why. */
  const attemptInstall = async (): Promise<boolean> => {
    if (blocker || password === "") return true;
    setPasswordError(null);
    setError(null);
    const connectId = `install-key:${newId("install")}`;
    connectIdRef.current = connectId;
    try {
      const outcome = await installSshPublicKey({
        settings: target.settings,
        keyPath,
        password,
        connectionName: target.connectionName,
        connectId,
      });
      setPassword("");
      setResult(installResultFor(outcome, where));
      return true;
    } catch (err) {
      // Told apart like the connect screen (#10127): a wrong password asks
      // again, a server that takes no passwords ends on Copy public key, and
      // any other failure reads like the same failure on the connect screen.
      const failure = installFailureFor(err, target.settings);
      if (failure.kind === "password") {
        setPasswordError(failure.message);
      } else if (failure.kind === "result") {
        setPassword("");
        setResult(failure.result);
      } else {
        setError(failure.failure);
      }
      return false;
    } finally {
      connectIdRef.current = null;
    }
  };

  // A failed install rejects the button's click, like the unlock dialog
  // (#5629, #10166): the button goes back to rest with no success flash and
  // no toast (`errorToast={false}`), and the inline error is the feedback.
  const handleInstall = async () => {
    if (!(await attemptInstall())) throw new Error("install failed");
  };

  const handleClose = (next: boolean) => {
    if (!next && connectIdRef.current) {
      void withLoggedFallback(
        cancelConnecting(connectIdRef.current),
        false,
        "ssh_key_install",
        "cancel the install connect"
      );
    }
    onOpenChange(next);
  };

  const handleSwitch = () => {
    target.switchToKeyAuth?.();
    setSwitched(true);
  };

  const installed = result?.kind === "success" || result?.kind === "info";

  const form = (
    <form id="install-ssh-key-form" className="credential-vault__form">
      <p className="credential-vault__note" data-testid="install-ssh-key-target">
        Adds the public key of {keyPath} to ~/.ssh/authorized_keys for{" "}
        <strong>{where || "this connection"}</strong>
        {hops > 0 && ` (through ${hops === 1 ? "1 jump host" : `${hops} jump hosts`})`}. The private
        key never leaves this computer.
      </p>
      {blocker ? (
        <InlineStatus kind="error" message={blocker} testId="install-ssh-key-blocker" />
      ) : (
        <SecretField
          label="Server password"
          hint="Used once to sign in for the install. It is not saved."
          error={passwordError ?? undefined}
          id="install-ssh-key-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
          data-testid="install-ssh-key-password"
        />
      )}
      {error && (
        <>
          <InlineStatus
            kind="error"
            role="alert"
            message={error.heading}
            detail={error.hint ?? undefined}
            testId="install-ssh-key-error"
          />
          {error.command && (
            <CommandBlock command={error.command} testId="install-ssh-key-error-command" />
          )}
          {error.raw && error.raw !== error.hint && <ConnectErrorDetails error={error.raw} />}
        </>
      )}
    </form>
  );

  const done = result && (
    <div className="credential-vault__form" data-testid="install-ssh-key-result">
      <InlineStatus
        kind={result.kind}
        message={result.message}
        detail={result.detail}
        testId="install-ssh-key-outcome"
      />
      {installed && (
        <p className="credential-vault__note" data-testid="install-ssh-key-next">
          {target.switchToKeyAuth && !switched
            ? "This connection still signs in with a password. Switch it to the key to use it."
            : onReconnect
              ? "Reconnect to sign in with the key."
              : "Save and connect to sign in with the key."}
        </p>
      )}
      <CopyPublicKeyResult status={copy.status} testId="install-ssh-key-copy-status" />
    </div>
  );

  const resultFooter = (
    <>
      {/* Copying is the way on when the server cannot take the install, so
          it is the primary and Close steps back (#10127). */}
      {result?.offerCopy && (
        <CopyPublicKeyButton
          key="copy"
          action={copy}
          variant="primary"
          testId="install-ssh-key-copy"
        />
      )}
      {result?.kind === "error" && !result.offerCopy && (
        <Button
          key="retry"
          variant="secondary"
          onClick={() => setResult(null)}
          data-testid="install-ssh-key-retry"
        >
          Try again
        </Button>
      )}
      {installed && target.switchToKeyAuth && !switched && (
        <Button
          key="switch"
          variant="secondary"
          onClick={handleSwitch}
          data-testid="install-ssh-key-switch"
        >
          Switch to SSH key
        </Button>
      )}
      <Button
        key="close"
        variant={result?.offerCopy ? "secondary" : "primary"}
        onClick={() => {
          onOpenChange(false);
          if (installed && onReconnect) onReconnect();
        }}
        data-testid="install-ssh-key-done"
      >
        {installed && onReconnect ? "Reconnect" : "Close"}
      </Button>
    </>
  );

  const formFooter = (
    <>
      <Button key="cancel" variant="secondary" onClick={() => handleClose(false)}>
        Cancel
      </Button>
      <Button
        key="install"
        type="submit"
        form="install-ssh-key-form"
        variant="primary"
        onClick={handleInstall}
        errorToast={false}
        pendingLabel="Installing…"
        disabled={blocker !== null || password === ""}
        data-testid="install-ssh-key-submit"
      >
        Install key
      </Button>
    </>
  );

  return (
    <Modal
      open={open}
      onOpenChange={handleClose}
      title={<span data-testid="install-ssh-key-title">Install key on server</span>}
      footer={result ? resultFooter : formFooter}
    >
      {done || form}
    </Modal>
  );
}
