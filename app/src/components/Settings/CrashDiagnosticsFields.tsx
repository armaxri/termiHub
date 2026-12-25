import { registeredDefaultState } from "./settingDefaultRules";
import { useEffect, useState } from "react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { AppSettings } from "@/types/connection";
import type { LocalCrashReport } from "@/types/diagnostics";
import { Button, Toggle } from "@/components/ui";
import {
  openDiagnosticsExport,
  useDiagnosticsDialogStore,
} from "@/components/Diagnostics/diagnosticsDialogStore";
import { listCrashReports, readCrashReport } from "@/services/api";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { crashReportLabel, crashReportMeta } from "@/utils/crashReportName";
import { SettingsField } from "./SettingsField";
import { settingAnchor } from "./settingsAnchors";
import type { SettingsUpdate } from "./GeneralSettings";

import { ICON_SIZE } from "@/components/ui/iconSize";
import "./CrashDiagnosticsFields.css";
interface CrashDiagnosticsFieldsProps {
  settings: AppSettings;
  onChange: (update: SettingsUpdate) => void;
}

/** How many of the newest crash reports the list shows. */
const SHOWN_CRASH_REPORTS = 5;

/**
 * One past crash report (#8573): when it happened, in the local date and time,
 * and the version that crashed, both read from the report's own header (the
 * time falls back to the file name's). The file name is the secondary line.
 * "View report" is the crash notice's wording for the same action.
 */
interface CrashReportRowProps {
  /** The report's file name. */
  name: string;
}

function CrashReportRow({ name }: CrashReportRowProps) {
  const [text, setText] = useState<string | null>(null);
  const setViewedReport = useDiagnosticsDialogStore((s) => s.setViewedReport);

  useEffect(() => {
    let cancelled = false;
    // Unreadable: the row keeps the file name's time and no version.
    void withLoggedFallback(readCrashReport(name), null, "crash_report", `read ${name}`).then(
      (t) => {
        if (!cancelled) setText(t);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [name]);

  const meta = crashReportMeta(name, text);
  const label = crashReportLabel(name, meta);
  return (
    <li className="crash-reports__row">
      <span className="crash-reports__text">
        <span className="crash-reports__time" data-testid={`settings-crash-report-time-${name}`}>
          {label}
          {meta.version && <span className="crash-reports__build"> · Version {meta.version}</span>}
        </span>
        {label !== name && <span className="crash-reports__name">{name}</span>}
      </span>
      <Button
        variant="link"
        size="sm"
        onClick={() => setViewedReport(name)}
        data-testid={`settings-crash-report-view-${name}`}
      >
        View report
      </Button>
    </li>
  );
}

/**
 * The local crash reports, newest first (#7020). The next-start notice is shown
 * once; this list keeps every report on this computer reachable afterwards.
 */
function LocalCrashReportsField() {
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
              <CrashReportRow key={r.name} name={r.name} />
            ))}
          </ul>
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
