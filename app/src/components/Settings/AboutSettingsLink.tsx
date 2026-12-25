import { useAppStore } from "@/store/appStore";
import { Button } from "@/components/ui";
import { SettingsField } from "./SettingsField";
import { settingAnchor } from "./settingsAnchors";

interface AboutSettingsLinkProps {
  /** The matched registry ids during a search; undefined shows the row. */
  visibleFields?: Set<string>;
}

/**
 * The way to About termiHub from Settings (#8404). About is an overlay, not a
 * Settings page, so its registry entry (`aboutTermihub`) lives on Updates and
 * this row opens it: "about", "license" or "third-party" find it.
 */
export function AboutSettingsLink({ visibleFields }: AboutSettingsLinkProps) {
  const openOverlayView = useAppStore((s) => s.openOverlayView);
  if (visibleFields && !visibleFields.has("aboutTermihub")) return null;
  return (
    <div className="settings-panel__section" data-testid="settings-about-link">
      <SettingsField
        anchor={settingAnchor("aboutTermihub")}
        label="About termiHub"
        hint="Version, build, license, third-party notices and project links."
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openOverlayView("about")}
            data-testid="settings-open-about"
          >
            Open about termiHub
          </Button>
        }
      />
    </div>
  );
}
