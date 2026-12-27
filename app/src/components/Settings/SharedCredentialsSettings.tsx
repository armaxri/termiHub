import { t, tf } from "@/i18n/catalog";
import { useCallback, useState } from "react";
import { KeyRound, Plus, RefreshCw } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  Button,
  ConfirmDeleteDialog,
  DeleteMenuItem,
  InlineRenameInput,
  MenuItem,
  RenameMenuItem,
  RowMenu,
  toast,
  type InlineRenameInputProps,
} from "@/components/ui";
import { useNamedCredentials } from "@/hooks/useNamedCredentials";
import { useFlatRovingNav, type FlatRovingItemProps } from "@/hooks/useFlatRovingNav";
import { useInlineRename } from "@/hooks/useInlineRename";
import {
  deleteNamedCredential,
  isNamedCredentialError,
  renameNamedCredential,
} from "@/services/namedCredentials";
import type { NamedCredential } from "@/types/generated/NamedCredential";
import type { NamedCredentialEntry } from "@/types/generated/NamedCredentialEntry";
import type { NamedCredentialUsage } from "@/types/generated/NamedCredentialUsage";
import { credentialStorageOffText } from "@/utils/credentialStorageCopy";
import {
  kindLabel,
  SharedCredentialDialog,
  type SharedCredentialDialogMode,
} from "./SharedCredentialDialog";
import "./CredentialVault.css";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
import { quoteName } from "@/utils/joinWords";
import { deleteMessage, deleteTitle } from "@/utils/deleteWording";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
/** "Used by 2 connections" / "Not used". */
export function usageSummary(usages: NamedCredentialUsage[]): string {
  if (usages.length === 0) return "Not used";
  return `Used by ${usages.length} connection${usages.length === 1 ? "" : "s"}`;
}

/**
 * Why `name` cannot be the new name of credential `id`: another credential
 * already has it (compared without case), or `null` when it is free.
 */
export function sharedCredentialNameError(
  entries: readonly NamedCredentialEntry[],
  id: string,
  name: string
): string | null {
  const lower = name.trim().toLowerCase();
  const taken = entries.some(
    (e) => e.credential.id !== id && e.credential.name.trim().toLowerCase() === lower
  );
  return taken ? tf("savedPasswords.shared.nameTaken", { name: quoteName(name.trim()) }) : null;
}

/** A refused delete: the credential and who still uses it. */
interface InUseRefusal {
  message: string;
  usages: NamedCredentialUsage[];
}

/**
 * Settings ▸ Passwords section managing shared named credentials (#3557): one
 * password or key passphrase that many connections use and that is rotated in
 * one place. Deleting a credential that connections still use is refused, and
 * the refusal lists them.
 *
 * Its rows are a saved-item list like any other (#9688): F2 or the row menu's
 * Rename renames in place, the menu also changes the secret (a dialog, since
 * it asks for the secret) and deletes, and Delete on a row deletes. A delete
 * always asks and has no Undo: the secret cannot be put back.
 */
export function SharedCredentialsSettings() {
  const credentialStoreStatus = useAppStore((s) => s.credentialStoreStatus);
  const requestUnlock = useAppStore((s) => s.requestUnlock);
  const { entries } = useNamedCredentials();
  const [dialog, setDialog] = useState<SharedCredentialDialogMode | null>(null);
  const [pendingDelete, setPendingDelete] = useState<NamedCredential | null>(null);
  const [refusal, setRefusal] = useState<InUseRefusal | null>(null);

  const mode = credentialStoreStatus?.mode ?? "none";
  const status = credentialStoreStatus?.status;
  // With passwords not saved the section collapses to its heading and the
  // one storage-off line: no paragraph about a feature that cannot work (#5875).
  const storageOff = mode === "none";
  const unavailable =
    mode === "none"
      ? credentialStorageOffText("use shared credentials")
      : mode === "master_password" && status === "unavailable"
        ? "Set up a master password first."
        : null;

  const ensureUnlocked = useCallback(async (): Promise<boolean> => {
    if (mode === "master_password" && status === "locked") return await requestUnlock();
    return true;
  }, [mode, status, requestUnlock]);

  const open = useCallback(
    async (next: SharedCredentialDialogMode) => {
      setRefusal(null);
      if (await ensureUnlocked()) setDialog(next);
    },
    [ensureUnlocked]
  );

  const askDelete = useCallback(
    async (credential: NamedCredential) => {
      setRefusal(null);
      if (await ensureUnlocked()) setPendingDelete(credential);
    },
    [ensureUnlocked]
  );

  const confirmDelete = useCallback(async () => {
    const credential = pendingDelete;
    if (!credential) return;
    setPendingDelete(null);
    try {
      await deleteNamedCredential(credential.id);
    } catch (err) {
      if (isNamedCredentialError(err) && err.kind === "inUse") {
        setRefusal({ message: err.message, usages: err.usages });
        return;
      }
      toast.failure({ title: "Couldn't delete the credential", reason: err });
    }
  }, [pendingDelete]);

  // F2 and the row menu's Rename rename in place (#9688), as in every other
  // saved-item list. A name another credential has is refused under the field.
  const renaming = useInlineRename({
    rename: async (id, name) => {
      setRefusal(null);
      try {
        await renameNamedCredential(id, name);
      } catch (err) {
        toast.failure({
          title: "Couldn't rename the credential",
          reason: isNamedCredentialError(err) ? err.message : err,
        });
      }
    },
    validate: (id, name) => sharedCredentialNameError(entries, id, name),
    focusRow: (id) => nav.focusRow(entries.findIndex((e) => e.credential.id === id)),
  });
  const nav = useFlatRovingNav<NamedCredentialEntry, HTMLLIElement>(
    entries,
    (e) => e.credential.name,
    // A credential has nothing to open: its actions are in its menu.
    () => {},
    {
      onRename: (e) => renaming.start(e.credential.id),
      onDelete: (e) => void askDelete(e.credential),
    }
  );

  return (
    <div
      {...settingAnchorProps(settingAnchor("sharedCredentials"))}
      className="settings-panel__section"
      data-testid="shared-credentials"
      data-collapsed={storageOff ? "true" : undefined}
    >
      {/* The list's add action sits beside its title, like every settings list's
          (#8056). With no store creating cannot work, so the line below replaces it (#5685). */}
      <div className="settings-panel__section-header">
        <SettingsSectionHeading>Shared credentials</SettingsSectionHeading>
        {!storageOff && (
          <div className="settings-panel__section-actions">
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus size={ICON_SIZE.sm} />}
              disabled={unavailable !== null}
              onClick={() => void open({ kind: "create" })}
              data-testid="shared-credentials-create"
            >
              New shared credential…
            </Button>
          </div>
        )}
      </div>
      {!storageOff && (
        <p className="settings-panel__description" data-testid="shared-credentials-description">
          A password or key passphrase that several connections use. Change it here once and every
          connection that uses it picks up the new secret. Choose one in a connection&apos;s
          Authentication settings.
        </p>
      )}
      {unavailable && (
        <p className="settings-panel__description" data-testid="shared-credentials-unavailable">
          {unavailable}
        </p>
      )}
      {entries.length > 0 && (
        <ul
          role="tree"
          aria-label="Shared credentials"
          className="shared-credentials__list"
          data-testid="shared-credentials-list"
          onKeyDown={nav.onKeyDown}
        >
          {entries.map((entry, index) => (
            <SharedCredentialRow
              key={entry.credential.id}
              entry={entry}
              rotateDisabledReason={unavailable}
              rowProps={nav.getItemProps(index)}
              rename={renaming.fieldFor(entry.credential.id, entry.credential.name)}
              onRename={() => renaming.start(entry.credential.id)}
              onRotate={() => void open({ kind: "rotate", credential: entry.credential })}
              onDelete={() => void askDelete(entry.credential)}
            />
          ))}
        </ul>
      )}
      {refusal && (
        <div
          className="credential-vault__warning"
          role="alert"
          data-testid="shared-credentials-in-use"
        >
          <p className="shared-credentials__refusal">{refusal.message}</p>
          <ul className="shared-credentials__users">
            {refusal.usages.map((u) => (
              <li key={`${u.ownerKind}:${u.ownerId}`}>
                {u.ownerName}
                {u.ownerKind === "agent" ? " (remote agent)" : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
      <SharedCredentialDialog mode={dialog} onClose={() => setDialog(null)} />
      {/* The shared delete confirmation (#9688). It always asks and offers no
          Undo: a deleted secret cannot be put back. */}
      <ConfirmDeleteDialog
        open={pendingDelete !== null}
        title={pendingDelete ? deleteTitle("credential", pendingDelete.name) : ""}
        message={deleteMessage([t("savedPasswords.shared.removeDetail")], false)}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}

interface SharedCredentialRowProps {
  entry: NamedCredentialEntry;
  /** Why "Change secret…" is off (no store to save it in), or `null`. */
  rotateDisabledReason: string | null;
  /** The list's roving-focus props for this row (ref included). */
  rowProps: FlatRovingItemProps<HTMLLIElement>;
  /** The inline rename field while the row is being renamed. */
  rename?: InlineRenameInputProps;
  onRename: () => void;
  onRotate: () => void;
  onDelete: () => void;
}

/**
 * One shared credential: name, kind and usage, and the shared row menu
 * (#9688) with Rename (F2), Change secret… and Delete… (Delete), on
 * right-click, its "…" button and Shift+F10.
 */
function SharedCredentialRow({
  entry,
  rotateDisabledReason,
  rowProps,
  rename,
  onRename,
  onRotate,
  onDelete,
}: SharedCredentialRowProps) {
  const { credential, usages } = entry;
  const tid = `shared-credential-${credential.id}`;
  const meta = `${kindLabel(credential.kind)} · ${usageSummary(usages)}`;
  const { ref, ...focusProps } = rowProps;
  const items = (
    <>
      <RenameMenuItem
        onSelect={onRename}
        testId={`shared-credential-menu-rename-${credential.id}`}
      />
      <MenuItem
        icon={<RefreshCw size={ICON_SIZE.sm} />}
        onSelect={onRotate}
        disabledReason={rotateDisabledReason}
        data-testid={`shared-credential-rotate-${credential.id}`}
      >
        {t("savedPasswords.shared.rotateItem")}
      </MenuItem>
      <DeleteMenuItem onSelect={onDelete} testId={`shared-credential-delete-${credential.id}`} />
    </>
  );
  return (
    <RowMenu
      items={items}
      label={tf("rowMenu.more", { name: credential.name })}
      disabled={rename !== undefined}
      buttonTestId={`${tid}-menu`}
      contextTestId={`${tid}-context-menu`}
      dropdownTestId={`${tid}-dropdown`}
    >
      {(more) => (
        <li
          ref={ref}
          {...focusProps}
          className="shared-credentials__row"
          data-testid={tid}
          aria-label={`${credential.name}, ${meta}`}
        >
          <KeyRound size={ICON_SIZE.sm} className="shared-credentials__icon" aria-hidden />
          <div className="shared-credentials__text">
            {rename ? (
              <InlineRenameInput {...rename} testId={`shared-credential-rename-${credential.id}`} />
            ) : (
              <span className="shared-credentials__name">
                <CutName text={credential.name} tooltip />
              </span>
            )}
            <span
              className="shared-credentials__meta"
              title={usages.map((u) => u.ownerName).join(", ") || undefined}
            >
              {meta}
            </span>
          </div>
          {!rename && <div className="shared-credentials__row-actions">{more}</div>}
        </li>
      )}
    </RowMenu>
  );
}
