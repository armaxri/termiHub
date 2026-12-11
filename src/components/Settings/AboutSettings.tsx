import { useState } from "react";
import {
  BookOpen,
  Bug,
  Github,
  ExternalLink,
  FileText,
  RefreshCw,
  ScrollText,
  Shield,
} from "lucide-react";
import { openExternalUrl } from "@/services/openExternalUrl";
import { useAppInfo } from "@/hooks/useAppInfo";
import { frontendLog } from "@/utils/frontendLog";
import { Button } from "@/components/ui";
import { BuildInfoBlock } from "@/components/Help/BuildInfoBlock";
import { openReportProblem } from "@/components/Help/reportProblemStore";
import { openDocumentation, openReleaseNotes } from "@/services/helpActions";
import { REPO_URL, releaseNotesLabel } from "@/services/helpLinks";
import { useAppStore } from "@/store/appStore";
import { PRODUCT_SENTENCE } from "@/utils/productCopy";
import { ThirdPartyNoticesDialog } from "./ThirdPartyNoticesDialog";
import { errorMessage } from "@/utils/errorMessage";
import "./AboutSettings.css";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

import { ICON_SIZE } from "@/components/ui/iconSize";
const GITHUB_URL = REPO_URL;
const LICENSE_URL = "https://github.com/armaxri/termiHub/blob/main/LICENSE";
/**
 * The full privacy notice (`docs/privacy.md`); `PRIVACY.md` at the repo root links to it.
 * Kept a literal: `scripts/internal/check-privacy-notice.mjs` reads it. The
 * first-run welcome's privacy line links here too (#7198).
 */
export const PRIVACY_URL = "https://github.com/armaxri/termiHub/blob/main/docs/privacy.md";

/** Settings page section showing app version, project links, and license info. */
export function AboutSettings() {
  const appInfo = useAppInfo();
  const openOverlayView = useAppStore((s) => s.openOverlayView);
  const [noticesOpen, setNoticesOpen] = useState(false);

  const handleGitHub = async () => {
    try {
      await openExternalUrl(GITHUB_URL);
    } catch (err) {
      frontendLog("about", `Failed to open GitHub URL: ${errorMessage(err)}`);
      throw err;
    }
  };

  const handleLicense = async () => {
    try {
      await openExternalUrl(LICENSE_URL);
    } catch (err) {
      frontendLog("about", `Failed to open license URL: ${errorMessage(err)}`);
      throw err;
    }
  };

  const handlePrivacy = async () => {
    try {
      await openExternalUrl(PRIVACY_URL);
    } catch (err) {
      frontendLog("about", `Failed to open privacy URL: ${errorMessage(err)}`);
      throw err;
    }
  };

  const handleThirdPartyLicenses = () => {
    setNoticesOpen(true);
  };

  return (
    <div className="settings-panel__category" data-testid="about-settings">
      <SettingsSectionHeading>About</SettingsSectionHeading>

      <div className="about-settings__hero">
        <div className="about-settings__app-name">termiHub</div>
        <p className="about-settings__tagline" data-testid="about-description">
          {PRODUCT_SENTENCE}
        </p>
      </div>

      <div className="settings-panel__section">
        <BuildInfoBlock
          data-testid="about-build-info"
          versionTestId="about-version"
          buildTestId="about-git-hash"
          copyTestId="about-copy-build-info"
        />
        <div className="about-settings__info-table about-settings__license">
          <div className="about-settings__row">
            <span className="about-settings__label">License</span>
            <span>MIT</span>
          </div>
        </div>
        <div className="about-settings__updates">
          <Button
            variant="link"
            size="sm"
            icon={<RefreshCw size={ICON_SIZE.xs} />}
            onClick={() => openOverlayView("updates")}
            data-testid="about-check-updates"
          >
            Check for updates
          </Button>
        </div>
      </div>

      <div className="settings-panel__section">
        <div className="about-settings__actions" data-testid="about-help-actions">
          <Button
            variant="secondary"
            size="sm"
            icon={<BookOpen size={ICON_SIZE.xs} />}
            onClick={openDocumentation}
            data-testid="about-docs-link"
          >
            Documentation
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<FileText size={ICON_SIZE.xs} />}
            onClick={() => openReleaseNotes(appInfo)}
            data-testid="about-release-notes-link"
          >
            {releaseNotesLabel(appInfo)}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<Bug size={ICON_SIZE.xs} />}
            onClick={openReportProblem}
            data-testid="about-report-problem"
          >
            Report a problem…
          </Button>
        </div>
      </div>

      <div className="settings-panel__section">
        <div className="about-settings__actions">
          <Button
            variant="secondary"
            size="sm"
            icon={<Github size={ICON_SIZE.xs} />}
            onClick={handleGitHub}
            data-testid="about-github-link"
          >
            GitHub repository
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<ExternalLink size={ICON_SIZE.xs} />}
            onClick={handleLicense}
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
            onClick={handlePrivacy}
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
