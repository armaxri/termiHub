import { t, tf } from "@/i18n/catalog";
import { Button, Modal } from "@/components/ui";
import type { NamedCredentialUsage } from "@/types/generated/NamedCredentialUsage";
import { quoteName } from "@/utils/joinWords";
import "./CredentialVault.css";

/** A credential that cannot be deleted yet, and who still uses it. */
export interface SharedCredentialInUse {
  /** The credential's name, for the title. */
  name: string;
  /** The connections and remote agents that use it. */
  usages: readonly NamedCredentialUsage[];
}

/** Props of {@link SharedCredentialInUseDialog}. */
export interface SharedCredentialInUseDialogProps {
  /** The credential in use, or `null` while the dialog is closed. */
  inUse: SharedCredentialInUse | null;
  /** Open the editor of one user (a connection's, or a remote agent's). */
  onOpenUser: (usage: NamedCredentialUsage) => void;
  /** Close, any way but a user's link. */
  onClose: () => void;
}

/** A user's name as the list shows it: a remote agent says so. */
function userName(usage: NamedCredentialUsage): string {
  return usage.ownerKind === "agent"
    ? tf("savedPasswords.shared.inUse.agent", { name: usage.ownerName })
    : usage.ownerName;
}

/**
 * Why a shared credential cannot be deleted (#9755): the connections and
 * remote agents that still use it, each a link to its editor, where it can be
 * switched to another password source. It has one button, Close: there is
 * nothing to confirm, so Delete on a credential in use never asks a question
 * it will refuse.
 */
export function SharedCredentialInUseDialog({
  inUse,
  onOpenUser,
  onClose,
}: SharedCredentialInUseDialogProps) {
  return (
    <Modal
      open={inUse !== null}
      onOpenChange={(open) => !open && onClose()}
      title={
        <span data-testid="shared-credential-in-use-title">
          {inUse ? tf("savedPasswords.shared.inUse.title", { name: quoteName(inUse.name) }) : ""}
        </span>
      }
      footer={
        <Button variant="primary" onClick={onClose} data-testid="shared-credential-in-use-close">
          {t("savedPasswords.shared.inUse.close")}
        </Button>
      }
      data-testid="shared-credential-in-use-dialog"
    >
      <p className="shared-credentials__in-use-text">{t("savedPasswords.shared.inUse.body")}</p>
      <ul className="shared-credentials__users">
        {inUse?.usages.map((usage) => {
          const name = userName(usage);
          return (
            <li key={`${usage.ownerKind}:${usage.ownerId}`}>
              <Button
                variant="link"
                size="sm"
                aria-label={tf("savedPasswords.connections.openLabel", { name })}
                onClick={() => onOpenUser(usage)}
                data-testid={`shared-credential-user-${usage.ownerKind}-${usage.ownerId}`}
              >
                {name}
              </Button>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
