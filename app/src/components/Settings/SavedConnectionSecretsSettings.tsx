import { t } from "@/i18n/catalog";
import { useCallback, useEffect, useState } from "react";
import { KeyRound, Trash2 } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { Button, ConfirmDialog, toast } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
import { forgetSavedSecrets, listSavedSecretOwners } from "@/services/savedSecrets";
import type { SavedSecretKind } from "@/types/generated/SavedSecretKind";
import type { SavedSecretOwner } from "@/types/generated/SavedSecretOwner";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import "./CredentialVault.css";
import { quoteName } from "@/utils/joinWords";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";

const KIND_LABELS: Record<SavedSecretKind, string> = {
  password: "Password",
  keyPassphrase: "Key passphrase",
  sudoPassword: "Sudo password",
  field: "Other secrets",
};

/** "Password · Key passphrase" for one owner's saved kinds. */
export function savedKindsLabel(kinds: readonly SavedSecretKind[]): string {
  return kinds.map((k) => KIND_LABELS[k]).join(" · ");
}

/** "Saved for 1 connection" / "Saved for 3 connections". */
export function savedForLabel(count: number): string {
  return `Saved for ${count} connection${count === 1 ? "" : "s"}`;
}

/** The row's name: the owner's, or a placeholder for a left-over secret. */
function ownerName(owner: SavedSecretOwner): string {
  return owner.name ?? "Unknown connection";
}

/** What the list shows: loading, the store refused to list (locked), or the owners. */
type ListState =
  | { kind: "loading" }
  | { kind: "locked" }
  | { kind: "ready"; owners: SavedSecretOwner[] };

/**
 * Settings ▸ Passwords list of every connection with a saved password, key
 * passphrase or other secret (#6965), each with Forget. It is built from the
 * store's key names, never from values, so showing it raises no OS keychain
 * prompt. Shared credentials have their own section and are not listed here.
 */
export function SavedConnectionSecretsSettings() {
  const credentialStoreStatus = useAppStore((s) => s.credentialStoreStatus);
  const requestUnlock = useAppStore((s) => s.requestUnlock);
  const [list, setList] = useState<ListState>({ kind: "loading" });
  const [pendingForget, setPendingForget] = useState<SavedSecretOwner | null>(null);
  const [reload, setReload] = useState(0);

  const mode = credentialStoreStatus?.mode;
  const status = credentialStoreStatus?.status;
  const storageOff = mode === undefined || mode === "none";

  useEffect(() => {
    if (storageOff) return;
    let cancelled = false;
    listSavedSecretOwners()
      .then((owners) => {
        if (cancelled) return;
        setList(owners ? { kind: "ready", owners } : { kind: "locked" });
      })
      .catch((err: unknown) => {
        frontendLog("settings", `Saved secret list unavailable: ${errorMessage(err)}`);
        if (!cancelled) setList({ kind: "locked" });
      });
    return () => {
      cancelled = true;
    };
    // `status` re-reads after an unlock (or a lock).
  }, [storageOff, mode, status, reload]);

  const confirmForget = useCallback(async () => {
    const owner = pendingForget;
    if (!owner) return;
    setPendingForget(null);
    try {
      await forgetSavedSecrets(owner.ownerId);
    } catch (err) {
      toast.failure({
        title: `Couldn't forget the saved secrets of ${quoteName(ownerName(owner))}`,
        reason: err,
      });
    }
    // The row leaves the list: that is the feedback (#5859).
    setReload((n) => n + 1);
  }, [pendingForget]);

  if (storageOff) return null;

  return (
    <div
      {...settingAnchorProps(settingAnchor("savedConnectionSecrets"))}
      className="settings-panel__section"
      data-testid="saved-connection-secrets"
    >
      <SettingsSectionHeading>Saved connection passwords</SettingsSectionHeading>
      {list.kind === "locked" && (
        <div data-testid="saved-connection-secrets-locked">
          <p className="settings-panel__description">{t("savedPasswords.connections.locked")}</p>
          <Button variant="secondary" size="sm" onClick={() => void requestUnlock()}>
            Unlock…
          </Button>
        </div>
      )}
      {list.kind === "ready" && list.owners.length === 0 && (
        <p className="settings-panel__description" data-testid="saved-connection-secrets-empty">
          No connection has a saved password or passphrase.
        </p>
      )}
      {list.kind === "ready" && list.owners.length > 0 && (
        <>
          <p className="settings-panel__description" data-testid="saved-connection-secrets-count">
            {savedForLabel(list.owners.length)}. Forget one to be asked for it again on the next
            connect.
          </p>
          <ul className="shared-credentials__list" data-testid="saved-connection-secrets-list">
            {list.owners.map((owner) => (
              <SavedSecretRow
                key={owner.ownerId}
                owner={owner}
                onForget={() => setPendingForget(owner)}
              />
            ))}
          </ul>
        </>
      )}
      <ConfirmDialog
        confirmVariant="danger"
        open={pendingForget !== null}
        variant="danger"
        title={`Forget the saved secrets of ${quoteName(pendingForget ? ownerName(pendingForget) : "")}?`}
        message={t("savedPasswords.connections.removeMessage")}
        confirmLabel="Forget"
        confirmErrorToast={false}
        onConfirm={confirmForget}
        onCancel={() => setPendingForget(null)}
        testIdBase="saved-connection-secret-forget"
      />
    </div>
  );
}

interface SavedSecretRowProps {
  owner: SavedSecretOwner;
  onForget: () => void;
}

/** One owner with saved secrets: its name, the kinds saved, and Forget. */
function SavedSecretRow({ owner, onForget }: SavedSecretRowProps) {
  const name = ownerName(owner);
  return (
    <li
      className="shared-credentials__row"
      data-testid={`saved-connection-secret-${owner.ownerId}`}
    >
      <KeyRound size={ICON_SIZE.sm} className="shared-credentials__icon" aria-hidden />
      <div className="shared-credentials__text">
        <span className="shared-credentials__name">
          <CutName text={name} tooltip />
        </span>
        <span className="shared-credentials__meta">{savedKindsLabel(owner.kinds)}</span>
      </div>
      <div className="shared-credentials__row-actions">
        <Button
          variant="ghost"
          size="sm"
          icon={<Trash2 size={ICON_SIZE.xs} />}
          onClick={onForget}
          aria-label={`Forget the saved secrets of ${name}`}
          data-testid={`saved-connection-secret-forget-${owner.ownerId}`}
        />
      </div>
    </li>
  );
}
