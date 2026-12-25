import { useCallback, useEffect, useState } from "react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { acknowledgeCrashReports, getCrashReportNotice } from "@/services/api";
import type { CrashReportNotice as Notice } from "@/types/diagnostics";
import { frontendLog } from "@/utils/frontendLog";
import { useDiagnosticsDialogStore } from "./diagnosticsDialogStore";
import {
  BottomBanner,
  BottomBannerAction,
  BottomBannerLink,
  useBottomBannerSlot,
  useBottomBannerStore,
} from "@/components/BottomBanners";
import { errorMessage } from "@/utils/errorMessage";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf, type MessageId } from "@/i18n/catalog";
import { useStartupRestoreStore, type StartupRestore } from "@/utils/startupRestore";
import "./Diagnostics.css";

/**
 * Non-blocking notice shown on the first start after a crash.
 *
 * The check runs after mount and is never awaited by startup; a failure just
 * leaves the notice hidden. Any action (view, dismiss) marks the report as seen
 * so the notice appears once per crash. The opt-out link persists
 * `showCrashReportNotice: false`, re-enabled from General settings.
 *
 * Actions (#5558, #5638, #5856): "View report" and "Close" in the shared
 * bottom-banner action row. Close is what most people want, so it is the main
 * (outlined, not filled, #5549) action on the right; View report is a ghost
 * button of the same size. Exporting lives in the report viewer, where the user
 * has seen what they would export. Turning the notices off is a small link
 * under the description that names its scope ("Don't tell me about future
 * crashes"), so it no longer sits first where the eye lands.
 *
 * What happened to the tabs (#8573): the description first says what became of
 * the tabs from before the crash, per restore mode ({@link crashNoticeTabsLine}),
 * then that the report stayed on this computer.
 */
/** The opt-out link, worded for its real scope: every future crash notice. */
export const CRASH_NOTICE_OPT_OUT_LABEL = "Don't tell me about future crashes";

/**
 * What became of the tabs from before the crash (#8573), in the words of the
 * restore mode that ran: reopened (Always), waiting in the prompt (Ask) or not
 * reopened (Never). `null` when there were no tabs, or startup has not decided.
 *
 * @param outcome - What startup did with the tabs from last time.
 */
export function crashNoticeTabsLine(outcome: StartupRestore | null): string | null {
  if (!outcome || outcome.kind === "none" || outcome.tabCount <= 0) return null;
  const count = outcome.tabCount;
  const id = `crash.notice.tabs.${outcome.kind}.${count === 1 ? "one" : "other"}` as MessageId;
  return tf(id, { count });
}

export function CrashReportNotice() {
  const enabled = useProjectedSettings().showCrashReportNotice ?? true;
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  const setViewedReport = useDiagnosticsDialogStore((s) => s.setViewedReport);
  const [notice, setNotice] = useState<Notice | null>(null);
  const markCrashChecked = useBottomBannerStore((s) => s.markCrashChecked);
  const restoreOutcome = useStartupRestoreStore((s) => s.outcome);
  const setCrashedLastTime = useStartupRestoreStore((s) => s.setCrashedLastTime);

  useEffect(() => {
    // #5753: the one-time file-manager offer waits for this check and stays
    // away for the whole session when it finds a crash.
    if (!enabled) {
      markCrashChecked("local", false);
      return;
    }
    let cancelled = false;
    getCrashReportNotice()
      .then((n) => {
        if (cancelled) return;
        markCrashChecked("local", n != null);
        // #8573: the "Reopen your tabs" prompt says the crash was why they closed.
        setCrashedLastTime(n != null);
        setNotice(n);
      })
      .catch((e) => {
        markCrashChecked("local", false);
        frontendLog("crash_report", `notice check failed: ${errorMessage(e)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, markCrashChecked, setCrashedLastTime]);

  const dismiss = useCallback(() => {
    setNotice(null);
    acknowledgeCrashReports().catch((e) =>
      frontendLog("crash_report", `acknowledge failed: ${errorMessage(e)}`)
    );
  }, []);

  const handleView = useCallback(() => {
    if (notice) setViewedReport(notice.name);
    dismiss();
  }, [notice, setViewedReport, dismiss]);

  const handleNeverShow = useCallback(async () => {
    dismiss();
    try {
      await updateSettingsWith((s) => ({ ...s, showCrashReportNotice: false }));
    } catch (e) {
      frontendLog("crash_report", `persisting opt-out failed: ${errorMessage(e)}`);
    }
  }, [dismiss, updateSettingsWith]);

  // #5548: the crash notice outranks every other bottom banner.
  const active = useBottomBannerSlot("crash-report", enabled && notice !== null);

  if (!enabled || !notice || !active) return null;

  const tabsLine = crashNoticeTabsLine(restoreOutcome);

  return (
    <BottomBanner
      tone="warning"
      role="status"
      data-testid="crash-report-notice"
      icon={<MEANING_ICONS.warning size={ICON_SIZE.md} />}
      title={t("crash.notice.title")}
      description={
        <>
          {tabsLine && <span data-testid="crash-report-notice-tabs">{tabsLine} </span>}
          {t("crash.notice.saved")}
        </>
      }
      footnote={
        <BottomBannerLink onClick={handleNeverShow} data-testid="crash-report-notice-never">
          {CRASH_NOTICE_OPT_OUT_LABEL}
        </BottomBannerLink>
      }
      actions={
        <>
          <BottomBannerAction onClick={handleView} data-testid="crash-report-notice-view">
            View report
          </BottomBannerAction>
          <BottomBannerAction main onClick={dismiss} data-testid="crash-report-notice-dismiss">
            Close
          </BottomBannerAction>
        </>
      }
    />
  );
}
