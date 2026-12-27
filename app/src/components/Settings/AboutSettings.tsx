import { useState } from "react";
import { BookOpen, Github, FileText, Scale, ScrollText, Shield } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useAppInfo } from "@/hooks/useAppInfo";
import { Button } from "@/components/ui";
import { BuildInfoBlock } from "@/components/Help/BuildInfoBlock";
import { BuildInfoRow } from "@/components/Help/BuildInfoRow";
import { openReportProblem } from "@/components/Help/reportProblemStore";
import { openDocumentation, openHelpUrl, openReleaseNotes } from "@/services/helpActions";
import { REPO_URL, releaseNotesLabel } from "@/services/helpLinks";
import { useAppStore } from "@/store/appStore";
import { openUpdatesPage } from "@/components/UpdateNotification/openUpdatesPage";
import { productSentence } from "@/utils/productCopy";
import { useConnectionTypesList } from "@/utils/connectionTypeWords";
import { ThirdPartyNoticesDialog } from "./ThirdPartyNoticesDialog";
import "./AboutSettings.css";
import { CheckForUpdatesButton } from "./CheckForUpdatesButton";

import { ICON_SIZE } from "@/components/ui/iconSize";
const GITHUB_URL = REPO_URL;
const LICENSE_URL = "https://github.com/armaxri/termiHub/blob/main/LICENSE";
/**
 * The privacy notice (`docs/privacy.md`).
 * Kept a literal: `scripts/internal/check-privacy-notice.mjs` reads it. The
 * first-run welcome's privacy line links here too (#7198).
 */
export const PRIVACY_URL = "https://github.com/armaxri/termiHub/blob/main/docs/privacy.md";

/**
 * The About view: app version, project links and license info. It only shows
 * in the About dialog, whose title already names it, so it has no heading of
 * its own (#8409).
 */
export function AboutSettings() {
  const appInfo = useAppInfo();
  const connectionTypes = useConnectionTypesList();
  const closeOverlayView = useAppStore((s) => s.closeOverlayView);
  const [noticesOpen, setNoticesOpen] = useState(false);

  const handleThirdPartyLicenses = () => {
    setNoticesOpen(true);
  };

  return (
    <div className="settings-panel__category" data-testid="about-settings">
      <div className="about-settings__hero">
        <div className="about-settings__app-name">termiHub</div>
        <p className="about-settings__tagline" data-testid="about-description">
          {productSentence(connectionTypes)}
        </p>
      </div>

      <div className="settings-panel__section">
        <BuildInfoBlock
          data-testid="about-build-info"
          versionTestId="about-version"
          buildTestId="about-git-hash"
          copyTestId="about-copy-build-info"
        >
          <BuildInfoRow label="License">
            <span data-testid="about-license">MIT</span>
          </BuildInfoRow>
        </BuildInfoBlock>
        {/* The same check as Updates; Settings ▸ Updates, its one home, then
            shows its result (#8409, #9373). About closes on the way there. */}
        <div className="about-settings__updates">
          <CheckForUpdatesButton
            data-testid="about-check-updates"
            onStarted={() => {
              closeOverlayView();
              openUpdatesPage();
            }}
          />
        </div>
      </div>

      {/* Two labelled link rows (#9112): where to get help, and the project and
          its legal texts. */}
      <div
        className="settings-panel__section"
        role="group"
        aria-labelledby="about-help-actions-label"
      >
        <h3
          className="about-settings__group-label"
          id="about-help-actions-label"
          data-testid="about-help-actions-label"
        >
          Help
        </h3>
        <div className="about-settings__actions" data-testid="about-help-actions">
          <Button
            variant="secondary"
            size="sm"
            icon={<BookOpen size={ICON_SIZE.xs} />}
            onClick={openDocumentation}
            opensExternal
            data-testid="about-docs-link"
          >
            Documentation
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<FileText size={ICON_SIZE.xs} />}
            onClick={() => openReleaseNotes(appInfo)}
            opensExternal
            data-testid="about-release-notes-link"
          >
            {releaseNotesLabel(appInfo)}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<MEANING_ICONS.reportProblem size={ICON_SIZE.xs} />}
            onClick={openReportProblem}
            data-testid="about-report-problem"
          >
            Report a problem…
          </Button>
        </div>
      </div>

      <div
        className="settings-panel__section"
        role="group"
        aria-labelledby="about-project-actions-label"
      >
        <h3
          className="about-settings__group-label"
          id="about-project-actions-label"
          data-testid="about-project-actions-label"
        >
          Project &amp; legal
        </h3>
        <div className="about-settings__actions" data-testid="about-project-actions">
          <Button
            variant="secondary"
            size="sm"
            icon={<Github size={ICON_SIZE.xs} />}
            onClick={() => openHelpUrl(GITHUB_URL)}
            opensExternal
            data-testid="about-github-link"
          >
            GitHub repository
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<Scale size={ICON_SIZE.xs} />}
            onClick={() => openHelpUrl(LICENSE_URL)}
            opensExternal
            data-testid="about-license-link"
          >
            View license
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<ScrollText size={ICON_SIZE.xs} />}
            onClick={handleThirdPartyLicenses}
            data-testid="about-third-party-licenses-link"
          >
            Third-party licenses
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<Shield size={ICON_SIZE.xs} />}
            onClick={() => openHelpUrl(PRIVACY_URL)}
            opensExternal
            data-testid="about-privacy-link"
          >
            Privacy
          </Button>
        </div>
      </div>

      <ThirdPartyNoticesDialog open={noticesOpen} onOpenChange={setNoticesOpen} />
    </div>
  );
}
