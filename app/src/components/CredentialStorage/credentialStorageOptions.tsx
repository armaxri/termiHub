import { KeyRound, LockKeyhole, ShieldOff, type LucideIcon } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import type { RadioGroupOption } from "@/components/ui";
import type { CredentialStorageMode } from "@/types/credential";
import { credentialStorageChoices } from "@/utils/credentialStorageCopy";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./CredentialStorageChooser.css";

/**
 * One icon per storage mode, so each card's icon says what the option is
 * instead of repeating the same shield on all three (#5560).
 */
export const CREDENTIAL_STORAGE_ICONS: Record<CredentialStorageMode, LucideIcon> = {
  os_keychain: KeyRound,
  master_password: LockKeyhole,
  none: ShieldOff,
};

/**
 * The credential-storage radio cards, built from the one shared option list
 * ({@link credentialStorageChoices}). The first-use chooser and Settings ▸
 * Passwords ▸ Credential storage both render these, so the two surfaces show
 * the same order, names, descriptions and Recommended badge (#5553). Only the
 * test ids differ per surface. On a `portable` copy the badge moves to Master
 * password and the system store's card adds one line under its description
 * saying it stays on this computer (#7200). When the system store can't be
 * reached (`systemStoreReachable === false`, #9477) the badge moves to Master
 * password too and the card's line says why, in the same note slot.
 */
export function credentialStorageRadioOptions(
  testIdFor: (mode: CredentialStorageMode) => string,
  portable = false,
  systemStoreReachable?: boolean | null
): RadioGroupOption[] {
  return credentialStorageChoices(undefined, portable, systemStoreReachable).map((option) => {
    const Icon = CREDENTIAL_STORAGE_ICONS[option.mode];
    return {
      value: option.mode,
      label: (
        <>
          <Icon
            size={ICON_SIZE.sm}
            aria-hidden="true"
            className="credential-storage-option__icon"
            data-testid={`${testIdFor(option.mode)}-icon`}
            data-icon={option.mode}
          />
          <span>{option.label}</span>
          {option.badge && (
            <span
              className="credential-storage-option__badge"
              data-testid={`${testIdFor(option.mode)}-badge`}
            >
              {option.badge}
            </span>
          )}
        </>
      ),
      description: option.note ? (
        <>
          {option.description}
          <span
            className="credential-storage-option__note"
            data-testid={`${testIdFor(option.mode)}-note`}
          >
            <MEANING_ICONS.warning
              size={ICON_SIZE.sm}
              aria-hidden="true"
              className={`credential-storage-option__note-icon ${MEANING_TONE_CLASS.warning}`}
            />
            {/* A leading space keeps the two sentences apart in the accessible description. */}
            <span> {option.note}</span>
          </span>
        </>
      ) : (
        option.description
      ),
      "data-testid": testIdFor(option.mode),
    };
  });
}
