import { Button } from "@/components/ui";
import { t } from "@/i18n/catalog";

/**
 * The line under a remote desktop's Resolution when it is Dynamic but Scale
 * mode will never let it resize (#9448), with the one-click fix: Switch sets
 * Scale mode to "Resize remote to tab". Same line-plus-link look as the
 * storage-off line under Save password.
 */
export function ResolutionScaleNote({ onSwitch }: { onSwitch: () => void }) {
  return (
    <div className="settings-form__storage-off" data-testid="field-resolutionMode-scale-note">
      <p className="settings-form__hint" role="status">
        {t("remoteDesktop.resolutionScaleNote")}
      </p>
      <Button
        variant="link"
        onClick={(e) => {
          e.preventDefault();
          onSwitch();
        }}
        aria-label={t("remoteDesktop.resolutionScaleNote.switchLabel")}
        data-testid="field-resolutionMode-scale-switch"
      >
        {t("remoteDesktop.resolutionScaleNote.switch")}
      </Button>
    </div>
  );
}
