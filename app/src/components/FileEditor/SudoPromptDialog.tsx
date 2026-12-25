import { useState, useEffect, useCallback } from "react";
import { ShieldCheck } from "lucide-react";
import { Modal, Button, Checkbox, SecretField } from "@/components/ui";
import "./SudoPromptDialog.css";
import { isImeComposing } from "@/utils/imeComposition";
import { useAppStore } from "@/store/appStore";
import { SaveSecretRow, useSaveSecretRowState } from "@/components/PasswordPrompt/SaveSecretRow";
import { openCredentialStorageSetup } from "@/components/CredentialStorage/openCredentialStorageSetup";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Caching choices returned alongside the entered password. */
export interface SudoAuthorizeOptions {
  /** Keep the password in memory for the rest of this editor session. */
  rememberForSession: boolean;
  /**
   * Save the password in the credential store once the write succeeds. The
   * caller asks where to store it (no store chosen yet) or to unlock a locked
   * store first, as the connect prompt's save does (#8651).
   */
  persistToStore: boolean;
}

export interface SudoPromptDialogProps {
  /** Whether the dialog is open (controlled). */
  open: boolean;
  /** Host label (`user@host:port`) of the remote connection, for context. */
  hostLabel: string;
  /** Absolute remote path of the file being saved. */
  targetPath: string;
  /** 1-based attempt number; when > 1 the previous password was rejected. */
  attempt: number;
  /** Maximum number of attempts allowed (drives the "attempt X of N" counter). */
  maxAttempts: number;
  /** True while the parent verifies the submitted password (pending state). */
  busy?: boolean;
  /** Submit the entered password plus the caching choices. */
  onSubmit: (password: string, options: SudoAuthorizeOptions) => void;
  /** Cancel / dismiss without authorizing. */
  onCancel: () => void;
}

/** Split a `user@host:port` label into its user and host parts for display. */
function splitHostLabel(hostLabel: string): { user: string; host: string } {
  const at = hostLabel.indexOf("@");
  if (at < 0) return { user: "", host: hostLabel };
  return { user: hostLabel.slice(0, at), host: hostLabel.slice(at + 1) };
}

/**
 * Password prompt for a privilege-elevated (`sudo`) remote save.
 *
 * Composed from shared UI primitives (Modal / SecretField / Checkbox / Button)
 * and the connect prompt's save row ({@link SaveSecretRow}). The password is handed straight back to
 * the caller via {@link onSubmit}; this component never stores or logs it beyond
 * the controlled input, and clears it whenever the attempt changes (re-prompt).
 */
export function SudoPromptDialog({
  open,
  hostLabel,
  targetPath,
  attempt,
  maxAttempts,
  busy = false,
  onSubmit,
  onCancel,
}: SudoPromptDialogProps) {
  const [password, setPassword] = useState("");
  const [rememberForSession, setRememberForSession] = useState(true);
  const [persistToStore, setPersistToStore] = useState(false);

  // Reset all fields when the dialog (re)opens.
  useEffect(() => {
    if (open) {
      setPassword("");
      setRememberForSession(true);
      setPersistToStore(false);
    }
  }, [open]);

  // On a re-prompt (attempt bumped while the dialog stays open) clear only the
  // rejected password, preserving the user's caching choices.
  useEffect(() => {
    setPassword("");
  }, [attempt]);

  // The connect prompt's save row and states (#8651): live while a store is
  // active (locked too: saving asks to unlock) or not chosen yet, a "Turn on
  // saving…" line while storage is off by choice.
  const saveRowState = useSaveSecretRowState();
  const storeLocked = useAppStore((s) => s.credentialStoreStatus?.status === "locked");

  const { user, host } = splitHostLabel(hostLabel);

  const handleSubmit = useCallback(() => {
    if (!password || busy) return;
    onSubmit(password, {
      rememberForSession,
      persistToStore: saveRowState.saveable && persistToStore,
    });
  }, [password, busy, onSubmit, rememberForSession, persistToStore, saveRowState.saveable]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === "Enter") handleSubmit();
    },
    [handleSubmit]
  );

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      title="Save with sudo"
      description="Authenticate to write this read-only file with elevated privileges."
      data-testid="sudo-prompt-dialog"
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} data-testid="sudo-prompt-cancel">
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={<ShieldCheck size={ICON_SIZE.sm} />}
            onClick={handleSubmit}
            disabled={!password || busy}
            data-testid="sudo-prompt-submit"
          >
            {busy ? "Authorizing…" : "Authorize"}
          </Button>
        </>
      }
    >
      <p className="sudo-prompt__lead">
        Saving requires administrator (<code>sudo</code>) privileges on the remote host.
      </p>
      <dl className="sudo-prompt__facts">
        <div className="sudo-prompt__fact">
          <dt className="ui-section-label">Host</dt>
          <dd data-testid="sudo-prompt-host">{host}</dd>
        </div>
        <div className="sudo-prompt__fact">
          <dt className="ui-section-label">User</dt>
          <dd data-testid="sudo-prompt-user">{user || "(default)"}</dd>
        </div>
        <div className="sudo-prompt__fact">
          <dt className="ui-section-label">File</dt>
          <dd data-testid="sudo-prompt-target" title={targetPath}>
            {targetPath}
          </dd>
        </div>
      </dl>
      <SecretField
        label="sudo password"
        id="sudo-prompt-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        onKeyDown={handleKeyDown}
        autoFocus
        disabled={busy}
        // Enter is handled here only, never also on the Modal (#8651): the
        // field's key event bubbles to the dialog, so both would submit.
        error={
          attempt > 1 ? `Incorrect password. Attempt ${attempt} of ${maxAttempts}.` : undefined
        }
        errorTestId="sudo-prompt-error"
        data-testid="sudo-prompt-input"
      />
      <label className="sudo-prompt__option">
        <Checkbox
          checked={rememberForSession}
          onCheckedChange={setRememberForSession}
          disabled={busy}
          aria-label="Remember for this session"
          data-testid="sudo-prompt-remember"
        />
        <span className="sudo-prompt__option-label">Remember for this session</span>
      </label>
      <SaveSecretRow
        state={saveRowState}
        checked={persistToStore}
        onCheckedChange={setPersistToStore}
        disabled={busy}
        secretNoun="password"
        label="Save password"
        hint={
          storeLocked
            ? "Saved once the file is saved. You unlock the credential store first."
            : "Saved once the file is saved."
        }
        onTurnOnSaving={() => {
          onCancel();
          openCredentialStorageSetup();
        }}
        testIdPrefix="sudo-prompt"
      />
    </Modal>
  );
}
