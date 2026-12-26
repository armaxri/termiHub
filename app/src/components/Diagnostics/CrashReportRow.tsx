import { useEffect, useState } from "react";
import { Button, Checkbox } from "@/components/ui";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { crashReportLabel, crashReportMeta } from "@/utils/crashReportName";
import "./CrashReportRow.css";

/** The export preview's include checkbox, leading a {@link CrashReportRow}. */
export interface CrashReportRowCheckbox {
  /** The checkbox's id and test hook; the row's name is its label. */
  id: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

/** Props of {@link CrashReportRow}. */
export interface CrashReportRowProps {
  /** The report's file name. */
  name: string;
  /** Opens the report in the viewer. */
  onView: () => void;
  /** Its test hooks: `<prefix>-time-<name>` and `<prefix>-view-<name>`. */
  testIdPrefix: string;
  /**
   * Reads the report, for the version in its header. Without it the row names
   * only the time from the file name: a remote report is not read just to be listed.
   */
  read?: (name: string) => Promise<string>;
  /** Leads the name, e.g. the agent the report is on ("Build box: …"). */
  labelPrefix?: string;
  /** More about the report, after its file name ("Remote agent crash report · 1 KB"). */
  detail?: string;
  /** The export preview's include checkbox. */
  checkbox?: CrashReportRowCheckbox;
}

/**
 * One crash report (#8573, #9170): when it happened, in the local date and time,
 * and the version that crashed when its header is read; the file name is the
 * secondary line. "View report" is the crash notice's wording for the same
 * action. Settings' local list, an agent's Crash reports… and the export
 * preview all show a report with this row, so a report reads the same everywhere.
 */
export function CrashReportRow({
  name,
  onView,
  testIdPrefix,
  read,
  labelPrefix,
  detail,
  checkbox,
}: CrashReportRowProps) {
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    if (!read) return;
    let cancelled = false;
    // Unreadable: the row keeps the file name's time and no version.
    void withLoggedFallback(read(name), null, "crash_report", `read ${name}`).then((t) => {
      if (!cancelled) setText(t);
    });
    return () => {
      cancelled = true;
    };
  }, [name, read]);

  const meta = crashReportMeta(name, text);
  const label = crashReportLabel(name, meta);
  const secondary = [label !== name ? name : null, detail].filter(Boolean).join(" · ");
  const time = (
    <>
      {labelPrefix && `${labelPrefix}: `}
      {label}
      {meta.version && <span className="crash-reports__build"> · Version {meta.version}</span>}
    </>
  );
  return (
    <li className="crash-reports__row">
      {checkbox && (
        <Checkbox
          id={checkbox.id}
          checked={checkbox.checked}
          onCheckedChange={checkbox.onCheckedChange}
          data-testid={checkbox.id}
        />
      )}
      <span className="crash-reports__text">
        {checkbox ? (
          <label
            htmlFor={checkbox.id}
            className="crash-reports__time"
            data-testid={`${testIdPrefix}-time-${name}`}
          >
            {time}
          </label>
        ) : (
          <span className="crash-reports__time" data-testid={`${testIdPrefix}-time-${name}`}>
            {time}
          </span>
        )}
        {secondary && <span className="crash-reports__name">{secondary}</span>}
      </span>
      <Button
        variant="link"
        size="sm"
        onClick={onView}
        data-testid={`${testIdPrefix}-view-${name}`}
      >
        View report
      </Button>
    </li>
  );
}
