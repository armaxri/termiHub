import { registeredDefaultState } from "./settingDefaultRules";
import { useEffect, useState } from "react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { AppSettings } from "@/types/connection";
import type { LocalCrashReport } from "@/types/diagnostics";
import { Button, Toggle } from "@/components/ui";
import {
  openDiagnosticsExport,
  openLocalCrashReports,
  useDiagnosticsDialogStore,
} from "@/components/Diagnostics/diagnosticsDialogStore";
import { listCrashReports, readCrashReport } from "@/services/api";
import { CrashReportRow } from "@/components/Diagnostics/CrashReportRow";
import { SettingsField } from "./SettingsField";
import { settingAnchor } from "./settingsAnchors";
import type { SettingsUpdate } from "./GeneralSettings";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface CrashDiagnosticsFieldsProps {
  settings: AppSettings;
  onChange: (update: SettingsUpdate) => void;
}

/** How many of the newest crash reports the list shows. */
const SHOWN_CRASH_REPORTS = 5;

/**
 * The local crash reports, newest first (#7020). The next-start notice is shown
 * once; this list keeps every report on this computer reachable afterwards: the
 * newest few here, and Show all (N) opens the Help group's list of every one
 * (#10198), so the summary never names more reports than the user can reach.
 */
function LocalCrashReportsField() {
  const setViewedReport = useDiagnosticsDialogStore((s) => s.setViewedReport);
  const [reports, setReports] = useState<LocalCrashReport[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listCrashReports()
      .then((list) => {
        if (!cancelled) setReports(list);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const count = reports?.length ?? 0;
  const summary = failed
    ? "Could not list the crash reports."
    : reports === null
      ? "Looking for crash reports…"
      : count === 0
        ? "No crash reports. termiHub has not crashed on this computer."
        : `${count} crash ${count === 1 ? "report" : "reports"} on this computer.`;

  return (
    <SettingsField
      label="Crash reports"
      hint="Reports of earlier crashes, kept on this computer."
      help="termiHub writes a redacted crash report when it closes unexpectedly. View one to copy it or report the problem. Older reports are removed automatically."
      hintTestId="settings-crash-reports-hint"
      helpTestId="settings-crash-reports-help"
    >
      <div className="crash-reports" data-testid="settings-crash-reports">
        <span className="crash-reports__summary" data-testid="settings-crash-reports-summary">
          {summary}
        </span>
        {count > 0 && (
          <ul className="crash-reports__list">
            {reports!.slice(0, SHOWN_CRASH_REPORTS).map((r) => (
              <CrashReportRow
                key={r.name}
                name={r.name}
                read={readCrashReport}
                onView={() => setViewedReport(r.name)}
                testIdPrefix="settings-crash-report"
              />
            ))}
          </ul>
        )}
        {count > SHOWN_CRASH_REPORTS && (
          <Button
            variant="link"
            size="sm"
            onClick={openLocalCrashReports}
            className="crash-reports__show-all"
            data-testid="settings-crash-reports-show-all"
          >
            {`Show all (${count})`}
          </Button>
        )}
      </div>
    </SettingsField>
  );
}

/**
 * General → Diagnostics controls for local crash reports: the
 * next-start crash notice toggle, the list of past crash reports (#7020) and
 * the "Export diagnostics" entry point.
 */
export function CrashDiagnosticsFields({ settings, onChange }: CrashDiagnosticsFieldsProps) {
  return (
    <>
      <SettingsField
        anchor={settingAnchor("showCrashReportNotice")}
        label="Crash report notice"
        hint="Offer the crash report on the next start. Reports stay on this computer."
        help="After termiHub closes unexpectedly, the next start shows a notice offering to view or export the local crash report. Crash reports never leave this computer unless you export them."
        hintTestId="settings-show-crash-report-notice-hint"
        helpTestId="settings-show-crash-report-notice-help"
        defaultState={registeredDefaultState("showCrashReportNotice", settings, () =>
          onChange((prev) => ({ ...prev, showCrashReportNotice: undefined }))
        )}
      >
        <Toggle
          checked={settings.showCrashReportNotice ?? true}
          onCheckedChange={(checked) =>
            onChange((prev) => ({ ...prev, showCrashReportNotice: checked }))
          }
          data-testid="settings-show-crash-report-notice"
        />
      </SettingsField>
      <LocalCrashReportsField />
      <SettingsField
        label="Export diagnostics"
        hint="Save redacted logs and crash reports as a zip. Nothing is sent anywhere."
        help="The zip holds the recent redacted logs, the crash reports and version and platform info, saved to a location you choose, for attaching to a bug report."
        hintTestId="settings-export-diagnostics-hint"
        helpTestId="settings-export-diagnostics-help"
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<MEANING_ICONS.exportDiagnostics size={ICON_SIZE.sm} />}
            onClick={() => openDiagnosticsExport()}
            data-testid="settings-export-diagnostics"
          >
            Export diagnostics…
          </Button>
        }
      />
    </>
  );
}
