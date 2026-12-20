import { useState } from "react";
import { Plug } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Checkbox, ConfirmDialog } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import type { RestoreTabInfo } from "@/utils/restoreMode";
import { KEEPS_IN_BACKGROUND } from "@/utils/windowClose";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import "./SessionRestoreDialog.css";
import { CutName } from "@/components/ui/TruncatedText";

/**
 * Whether a tab is selected for restore. Defaults follow reachability — an
 * unreachable target starts unchecked — but an
 * explicit user toggle in `overrides` always wins. Because reachability arrives
 * asynchronously, deriving the default this way lets tabs the user has not
 * touched flip to reflect a late "unreachable" result without an effect.
 */
function isTabChecked(tab: RestoreTabInfo, override: boolean | undefined): boolean {
  if (override !== undefined) return override;
  return tab.reachability !== "unreachable";
}

/**
 * Startup "Reopen your last tabs?" dialog shown when the restore mode is
 * `ask` and a previous session is stored (see `resolveRestoreMode`).
 *
 * The copy names what comes back — tabs — not "the session" (#7078): the quit
 * dialog uses "session" for one live shell or connection, and those do not
 * come back. A note says so once: reopened tabs connect again, shells start
 * fresh, and only background sessions on a remote agent reattach. Each tab
 * that reattaches to one carries the quit dialog's "Keeps in background" pill
 * and icon (#7081), so the note is concrete per row.
 *
 * Self-contained: it reads the pending {@link RestorePrompt} from the store and
 * resolves it through `confirmRestorePrompt` / `dismissRestorePrompt`. The
 * "Remember my choice" opt-out persists the mode (`always` on Reopen, `never`
 * on the explicit Start fresh button) so the dialog is not shown again.
 *
 * Per-tab selection (#1931): each tab has a checkbox so the user restores only a
 * subset; the chosen indices are passed to `confirmRestorePrompt`. Tabs whose
 * connection target is unavailable (device offline / host unreachable) show a
 * warning icon and start unchecked.
 *
 * Composes the shared {@link ConfirmDialog}: "Reopen" is the primary confirm,
 * "Start fresh" is the cancel, and the opt-out rides the `dontAskAgain` slot.
 *
 * Escape / backdrop click are a *defer*, not "Start fresh" (#5155): they route
 * to `deferRestorePrompt`, which keeps the stored session, ignores "Remember my
 * choice", and asks again on the next launch.
 */
export function SessionRestoreDialog(): React.ReactElement | null {
  const restorePrompt = useAppStore((s) => s.restorePrompt);
  const confirmRestorePrompt = useAppStore((s) => s.confirmRestorePrompt);
  const dismissRestorePrompt = useAppStore((s) => s.dismissRestorePrompt);
  const deferRestorePrompt = useAppStore((s) => s.deferRestorePrompt);
  const [remember, setRemember] = useState(false);
  const [overrides, setOverrides] = useState<Record<number, boolean>>({});

  if (!restorePrompt) return null;

  const { tabCount, tabs } = restorePrompt;
  const selectedIndices = tabs.map((_, i) => i).filter((i) => isTabChecked(tabs[i], overrides[i]));
  const selectedCount = selectedIndices.length;
  const confirmLabel =
    selectedCount === tabCount
      ? t("restore.prompt.confirm")
      : tf("restore.prompt.confirmSelected", { count: selectedCount });
  const message =
    tabCount === 1
      ? t("restore.prompt.message.one")
      : tf("restore.prompt.message.other", { count: tabCount });

  return (
    <ConfirmDialog
      open
      title={t("restore.prompt.title")}
      description={t("restore.prompt.description")}
      message={message}
      confirmLabel={confirmLabel}
      cancelLabel={t("restore.prompt.cancel")}
      confirmVariant="primary"
      confirmErrorToast={false}
      confirmDisabled={selectedCount === 0}
      dontAskAgain={{
        checked: remember,
        onChange: setRemember,
        label: "Remember my choice",
        "data-testid": "session-restore-remember",
      }}
      testIdBase="session-restore"
      onConfirm={() => confirmRestorePrompt(remember, selectedIndices)}
      onCancel={() => dismissRestorePrompt(remember)}
      onDismiss={deferRestorePrompt}
      data-testid="session-restore-dialog"
    >
      <ul className="session-restore__tabs" data-testid="session-restore-tabs">
        {tabs.map((tab, index) => {
          const checked = isTabChecked(tab, overrides[index]);
          const unreachable = tab.reachability === "unreachable";
          return (
            <li
              key={index}
              className="session-restore__tab"
              data-testid={`session-restore-tab-${index}`}
            >
              <Checkbox
                checked={checked}
                onCheckedChange={(next) => setOverrides((prev) => ({ ...prev, [index]: next }))}
                aria-label={tf("restore.prompt.tabCheckbox", { title: tab.title })}
                data-testid={`session-restore-tab-checkbox-${index}`}
              />
              <span className="session-restore__tab-title">
                <CutName text={tab.title} tooltip />
              </span>
              {unreachable && (
                <span
                  className="session-restore__tab-warning"
                  data-testid={`session-restore-tab-warning-${index}`}
                >
                  <MEANING_ICONS.warning
                    className={MEANING_TONE_CLASS.warning}
                    size={ICON_SIZE.sm}
                    aria-hidden="true"
                  />
                  <span className="session-restore__tab-warning-text">
                    {tab.unreachableReason ?? "unavailable"}
                  </span>
                </span>
              )}
              {tab.reattaches && (
                <span
                  className="session-restore__tab-background"
                  title={t("restore.prompt.reattachesHint")}
                  data-testid={`session-restore-tab-background-${index}`}
                >
                  <Plug size={ICON_SIZE.sm} aria-hidden="true" />
                  {KEEPS_IN_BACKGROUND}
                </span>
              )}
              <span className="session-restore__tab-type">{tab.typeLabel}</span>
            </li>
          );
        })}
      </ul>
      <p className="session-restore__note" data-testid="session-restore-note">
        {t("restore.prompt.note")}
      </p>
    </ConfirmDialog>
  );
}
