import { useEffect, useState } from "react";

import { MEANING_ICONS } from "@/utils/meaningIcons";
import {
  Badge,
  ConfirmDialog,
  countedNoun,
  PickAllHeader,
  PickGroup,
  PickList,
  PickRow,
  Tooltip,
  type PickNoun,
} from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import type { RestoreTabInfo } from "@/utils/restoreMode";
import { KEEPS_IN_BACKGROUND } from "@/utils/windowClose";
import { MAIN_WINDOW_LABEL, windowDisplayName } from "@/types/window";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { useStartupRestoreStore } from "@/utils/startupRestore";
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

/** One saved window's tabs in the prompt, by their flat index (#8684). */
interface WindowTabGroup {
  windowId: string;
  indices: number[];
}

/**
 * The prompt's tabs grouped by the window they were in (#8684): the main
 * window first, then the other windows in the order they were saved. A tab
 * with no window id was in the main window.
 */
function groupTabsByWindow(tabs: RestoreTabInfo[]): WindowTabGroup[] {
  const groups: WindowTabGroup[] = [{ windowId: MAIN_WINDOW_LABEL, indices: [] }];
  tabs.forEach((tab, index) => {
    const windowId = tab.windowId ?? MAIN_WINDOW_LABEL;
    let group = groups.find((g) => g.windowId === windowId);
    if (!group) {
      group = { windowId, indices: [] };
      groups.push(group);
    }
    group.indices.push(index);
  });
  return groups.filter((g) => g.indices.length > 0);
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
 * "Don't ask again" opt-out persists the mode (`always` on Reopen, `never`
 * on the explicit Start fresh button) so the dialog is not shown again. A
 * line under it says what that means (#8547): `always` reopens every tab, so
 * after a partial pick it says the next starts reopen all tabs, not the ticked
 * ones.
 *
 * Per-tab selection (#1931): each tab has a checkbox so the user restores only a
 * subset, under the shared {@link PickAllHeader} (#8547) that ticks or clears
 * them all; the chosen indices are passed to `confirmRestorePrompt`. Tabs whose
 * connection target is unavailable (device offline / host unreachable) show a
 * warning icon and start unchecked.
 *
 * Each tab is a shared {@link PickRow} (#8439), the same row the restored-off
 * dialog uses: the kind at the end of the name line, the offline warning on
 * its own line below the name. At zero ticked the primary reads "Reopen
 * selected", disabled with its reason in the footer.
 *
 * When the tabs were in more than one window (#8684), the rows are grouped
 * under one shared {@link PickGroup} per window ("Main window · 4 tabs"), whose
 * box ticks or clears that window's tabs. A window whose tabs are all unticked
 * does not open. With one window the list stays flat.
 *
 * Composes the shared {@link ConfirmDialog}: "Reopen" is the primary confirm,
 * "Start fresh" is the cancel, and the opt-out rides the `dontAskAgain` slot.
 *
 * After a crash (#8573) the title and the message say so: "Reopen your tabs
 * from before the crash?" and "termiHub quit unexpectedly with 3 tabs open".
 * When the restore mode is "Always", startup asks instead after a crash
 * (#9369), and the description says why.
 *
 * One startup dialog at a time (#9369): the prompt waits while the unlock or
 * recovery dialog is open, the same way `RestoredOffHost` does. When it had to
 * wait, it rebuilds its list once that dialog closes (#9378), from the
 * connections loaded now (`refreshRestorePrompt`), so it never offers a tab
 * against a connection that was locked away or reset; such a tab reads
 * "connection deleted" and starts unticked.
 *
 * Escape / backdrop click are a *defer*, not "Start fresh" (#5155): they route
 * to `deferRestorePrompt`, which keeps the stored session, ignores "Don't ask
 * again", and asks again on the next launch.
 */
export function SessionRestoreDialog(): React.ReactElement | null {
  const restorePrompt = useAppStore((s) => s.restorePrompt);
  const confirmRestorePrompt = useAppStore((s) => s.confirmRestorePrompt);
  const dismissRestorePrompt = useAppStore((s) => s.dismissRestorePrompt);
  const deferRestorePrompt = useAppStore((s) => s.deferRestorePrompt);
  const crashed = useStartupRestoreStore((s) => s.crashedLastTime);
  const askedAfterCrash = useStartupRestoreStore((s) => s.askedAfterCrash);
  const refreshRestorePrompt = useAppStore((s) => s.refreshRestorePrompt);
  const busy = useAppStore((s) => s.unlockDialogOpen || s.recoveryDialogOpen);
  const [remember, setRemember] = useState(false);
  const [overrides, setOverrides] = useState<Record<number, boolean>>({});
  // #9378: the prompt waited for the unlock or recovery dialog, so its list
  // was built before the connections it names were loaded. Hidden until rebuilt.
  const [waited, setWaited] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  if (restorePrompt && busy && !waited) setWaited(true);
  if (!restorePrompt && waited) setWaited(false);

  useEffect(() => {
    if (!waited || busy || !restorePrompt) return;
    setWaited(false);
    setRebuilding(true);
    setOverrides({});
    void refreshRestorePrompt().finally(() => setRebuilding(false));
  }, [waited, busy, restorePrompt, refreshRestorePrompt]);

  if (!restorePrompt || busy || waited || rebuilding) return null;

  const { tabCount, tabs } = restorePrompt;
  const noun: PickNoun = {
    one: t("restore.prompt.selectAll.one"),
    many: t("restore.prompt.selectAll.many"),
  };
  const windowGroups = groupTabsByWindow(tabs);
  const selectedIndices = tabs.map((_, i) => i).filter((i) => isTabChecked(tabs[i], overrides[i]));
  const selectedCount = selectedIndices.length;
  const confirmLabel =
    selectedCount === tabCount
      ? t("restore.prompt.confirm")
      : selectedCount === 0
        ? t("restore.prompt.confirmNone")
        : tf("restore.prompt.confirmSelected", { count: selectedCount });
  // #8573: after a crash the prompt says the crash was why the tabs closed.
  const message = crashed
    ? tabCount === 1
      ? t("restore.prompt.crash.message.one")
      : tf("restore.prompt.crash.message.other", { count: tabCount })
    : tabCount === 1
      ? t("restore.prompt.message.one")
      : tf("restore.prompt.message.other", { count: tabCount });

  const renderRow = (index: number): React.ReactElement => {
    const tab = tabs[index];
    return (
      <PickRow
        key={index}
        id={`session-restore-tab-${index}-check`}
        checked={isTabChecked(tab, overrides[index])}
        onCheckedChange={(next) => setOverrides((prev) => ({ ...prev, [index]: next }))}
        checkboxLabel={tf("restore.prompt.tabCheckbox", { title: tab.title })}
        checkboxTestId={`session-restore-tab-checkbox-${index}`}
        data-testid={`session-restore-tab-${index}`}
        name={<CutName text={tab.title} tooltip />}
        kind={tab.typeLabel}
        badges={
          tab.reattaches && (
            // The quit dialog's "Keeps in background" pill, the same shared Badge (#9715).
            // Its hint is the shared Tooltip, focusable so a keyboard user reaches it (#9804).
            <Tooltip content={t("restore.prompt.reattachesHint")} side="top">
              <Badge
                tone="success"
                icon={<MEANING_ICONS.keepsRunning size={ICON_SIZE.xs} aria-hidden="true" />}
                tabIndex={0}
                data-testid={`session-restore-tab-background-${index}`}
              >
                {KEEPS_IN_BACKGROUND}
              </Badge>
            </Tooltip>
          )
        }
        status={
          tab.reachability === "unreachable"
            ? {
                kind: "warning",
                message: tab.unreachableReason ?? t("restore.prompt.unreachable"),
                testId: `session-restore-tab-warning-${index}`,
              }
            : undefined
        }
      />
    );
  };

  return (
    <ConfirmDialog
      open
      title={t(crashed ? "restore.prompt.crash.title" : "restore.prompt.title")}
      description={t(
        askedAfterCrash ? "restore.prompt.crash.askedInstead" : "restore.prompt.description"
      )}
      message={message}
      confirmLabel={confirmLabel}
      cancelLabel={t("restore.prompt.cancel")}
      confirmVariant="primary"
      confirmErrorToast={false}
      confirmDisabledReason={selectedCount === 0 ? t("restore.prompt.nothingChosen") : undefined}
      dontAskAgain={{
        checked: remember,
        onChange: setRemember,
        label: t("restore.prompt.remember"),
        hint:
          selectedCount === tabCount
            ? t("restore.prompt.rememberHint.all")
            : t("restore.prompt.rememberHint.partial"),
        "data-testid": "session-restore-remember",
      }}
      testIdBase="session-restore"
      onConfirm={() => confirmRestorePrompt(remember, selectedIndices)}
      onCancel={() => dismissRestorePrompt(remember)}
      onDismiss={deferRestorePrompt}
      data-testid="session-restore-dialog"
    >
      <PickAllHeader
        total={tabs.length}
        ticked={selectedCount}
        onCheckedChange={(on) =>
          setOverrides(Object.fromEntries(tabs.map((_, i) => [i, on] as const)))
        }
        noun={noun}
        testIdPrefix="session-restore"
      />
      <PickList className="session-restore__tabs" data-testid="session-restore-tabs">
        {windowGroups.length > 1
          ? windowGroups.map(({ windowId, indices }) => {
              const name = windowDisplayName(windowId);
              return (
                <PickGroup
                  key={windowId}
                  label={`${name} · ${countedNoun(indices.length, noun)}`}
                  total={indices.length}
                  ticked={indices.filter((i) => isTabChecked(tabs[i], overrides[i])).length}
                  onCheckedChange={(on) =>
                    setOverrides((prev) => ({
                      ...prev,
                      ...Object.fromEntries(indices.map((i) => [i, on] as const)),
                    }))
                  }
                  checkboxLabel={tf("restore.prompt.windowCheckbox", { window: name })}
                  testIdPrefix={`session-restore-window-${windowId}`}
                >
                  {indices.map((i) => renderRow(i))}
                </PickGroup>
              );
            })
          : tabs.map((_, index) => renderRow(index))}
      </PickList>
      <p className="session-restore__note" data-testid="session-restore-note">
        {t("restore.prompt.note")}
      </p>
    </ConfirmDialog>
  );
}
