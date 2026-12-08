import { useState } from "react";
import {
  BookOpen,
  Bug,
  Copy,
  Github,
  ExternalLink,
  FileText,
  RefreshCw,
  ScrollText,
  Shield,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useAppInfo } from "@/hooks/useAppInfo";
import { frontendLog } from "@/utils/frontendLog";
import { Button, Tooltip } from "@/components/ui";
import { openReportProblem } from "@/components/Help/reportProblemStore";
import { copyBuildInfo, openDocumentation, openReleaseNotes } from "@/services/helpActions";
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
 * Kept a literal: `scripts/internal/check-privacy-notice.mjs` reads it.
 */
const PRIVACY_URL = "https://github.com/armaxri/termiHub/blob/main/docs/privacy.md";

/** Settings page section showing app version, project links, and license info. */
export function AboutSettings() {
  const appInfo = useAppInfo();
  const openOverlayView = useAppStore((s) => s.openOverlayView);
  const [noticesOpen, setNoticesOpen] = useState(false);

  const handleGitHub = async () => {
    try {
      await openUrl(GITHUB_URL);
    } catch (err) {
      frontendLog("about", `Failed to open GitHub URL: ${errorMessage(err)}`);
      throw err;
    }
  };

  const handleLicense = async () => {
    try {
      await openUrl(LICENSE_URL);
    } catch (err) {
      frontendLog("about", `Failed to open license URL: ${errorMessage(err)}`);
      throw err;
    }
  };

  const handlePrivacy = async () => {
    try {
      await openUrl(PRIVACY_URL);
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
        <div className="about-settings__info-table">
          <div className="about-settings__row">
            <span className="about-settings__label">Version</span>
            <span data-testid="about-version">{appInfo ? `v${appInfo.version}` : "—"}</span>
          </div>
          <div className="about-settings__row">
            <span className="about-settings__label">Build</span>
            <span
              className="about-settings__hash"
              data-testid="about-git-hash"
              title="Git commit hash"
            >
              {appInfo ? appInfo.gitHash : "—"}
            </span>
            {appInfo && (
              <Tooltip content="Copy version and build">
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon={<Copy size={ICON_SIZE.xs} />}
                  onClick={() => copyBuildInfo(appInfo)}
                  errorToast={false}
                  aria-label="Copy version and build"
                  data-testid="about-copy-build-info"
                />
              </Tooltip>
            )}
          </div>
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
