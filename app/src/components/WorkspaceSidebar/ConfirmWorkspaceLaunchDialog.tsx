import { useState } from "react";
import { ConfirmDialog } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { quoteName } from "@/utils/joinWords";
import type { LayoutLoss } from "@/utils/layoutReplaceGuard";
import type { PendingWorkspaceLaunch } from "@/store/slices/layoutPersistenceSlice";
import { CloseLossList } from "@/components/Terminal/CloseLossList";
import { showEditorTab } from "@/utils/showEditorTab";
import { useCloseLossSaves } from "@/components/Terminal/useCloseLossSaves";
import { SavesIncompleteError, saveAllLabel } from "@/components/Terminal/closeLossSaveAll";
import { useSaveCurrentWorkspace } from "./useSaveCurrentWorkspace";
import { t } from "@/i18n/catalog";

/**
 * App-level confirmation shown before a workspace launch replaces the layout
 * while it would end live sessions or discard unsaved editors (#8542). Renders
 * the store's `pendingWorkspaceLaunch`, raised by `requestLaunchWorkspace` —
 * the one guarded entry point the sidebar, command palette and forwarded
 * `--workspace` all call — so no launch path can skip it. Renders nothing when
 * no launch is pending.
 *
 * Like every close dialog, it lists what is lost in the shared loss list
 * (#9148): each session that ends and each unsaved editor, with Save on the
 * editor rows. With unsaved editors, "Save all and launch" saves them first and
 * launches only once every save wrote. Besides Launch and Cancel, "Save layout
 * first…" opens the shared save-workspace flow and launches once the layout is
 * saved; cancelling the save comes back here.
 *
 * "Open in new window" (#9152) opens the workspace in new windows and keeps
 * everything here running; it is the primary while live sessions would end.
 * A revert of the active workspace ("Revert to saved…") asks here too, even
 * when nothing else is lost.
 */
export function ConfirmWorkspaceLaunchDialog() {
  const pending = useAppStore((s) => s.pendingWorkspaceLaunch);
  return pending ? <LaunchConfirm pending={pending} /> : null;
}

/** Props of {@link LaunchConfirm}. */
interface LaunchConfirmProps {
  pending: PendingWorkspaceLaunch;
}

/** The confirm for one pending launch, mounted only while one is pending. */
function LaunchConfirm({ pending }: LaunchConfirmProps) {
  const setPending = useAppStore((s) => s.setPendingWorkspaceLaunch);
  const launchWorkspace = useAppStore((s) => s.launchWorkspace);
  const launchInNewWindow = useAppStore((s) => s.launchWorkspaceInNewWindow);
  const saves = useCloseLossSaves();
  // While the save flow is open, this confirm steps aside.
  const [saving, setSaving] = useState(false);
  const saveFlow = useSaveCurrentWorkspace({
    onSaved: () => {
      setSaving(false);
      const request = useAppStore.getState().pendingWorkspaceLaunch;
      if (!request) return;
      setPending(null);
      void launchWorkspace(request.id);
    },
    onCancel: () => setSaving(false),
  });

  // A saved editor leaves the loss (#9148).
  const editors = pending.loss.rows.editors.filter((editor) => !saves.saved.has(editor.tabId));

  const handleConfirm = () => {
    setPending(null);
    void launchWorkspace(pending.id);
  };

  /** Save every unsaved editor, then launch; a failed save launches nothing. */
  const handleSaveAll = async () => {
    if (!(await saves.saveAll(editors.map((editor) => editor.tabId)))) {
      throw new SavesIncompleteError();
    }
    handleConfirm();
  };

  const handleSaveFirst = () => {
    setSaving(true);
    saveFlow.openSaveDialog();
  };

  /** Open it in new windows instead: nothing here ends (#9152). */
  const handleNewWindow = () => {
    setPending(null);
    void launchInNewWindow(pending.id);
  };

  const revert = pending.revert === true;
  const verb = revert ? "revert" : "launch";
  const offerSaveAll = editors.length > 0;
  // Live sessions would end: opening it in a new window, which keeps them
  // running, is the primary (#9152). A revert reopens this window's own
  // workspace, so it has no new-window route.
  const newWindowFirst = !revert && pending.loss.liveCount > 0;
  const replaceLabel = revert ? "Revert" : "Launch";
  // Beside "Open in new window", the replace is the red choice; with unsaved
  // editors it saves them first.
  const replace = {
    label: offerSaveAll ? saveAllLabel(verb) : replaceLabel,
    variant: "danger" as const,
    // As an alternate button it has no error-toast switch, and the rows
    // already say why a save failed, so a failed save resolves quietly.
    onClick: offerSaveAll ? () => handleSaveAll().catch(ignoreIncompleteSaves) : handleConfirm,
  };
  const newWindow = {
    label: t("workspace.openInNewWindow"),
    onClick: handleNewWindow,
    testId: "confirm-launch-workspace-new-window",
  };
  const saveFirst = {
    label: "Save layout first…",
    onClick: handleSaveFirst,
    testId: "confirm-launch-workspace-save-layout",
  };
  // With unsaved editors and nothing to end, saving them is the safe primary
  // and the plain replace the red choice beside it (#9148).
  const discardAction = { label: replaceLabel, variant: "danger" as const, onClick: handleConfirm };

  return (
    <>
      <ConfirmDialog
        // A save asking in its editor steps this aside too (#9254).
        open={!saving && saves.asking === null}
        variant="danger"
        title={revert ? "Revert to saved?" : launchTitle(pending.loss, editors.length)}
        message={
          revert
            ? revertMessage(pending.name, pending.loss.liveCount)
            : `Launching ${quoteName(pending.name)} replaces your current layout and loses what's marked below.`
        }
        confirmLabel={
          newWindowFirst ? newWindow.label : offerSaveAll ? saveAllLabel(verb) : replaceLabel
        }
        confirmVariant={newWindowFirst || offerSaveAll ? "primary" : "danger"}
        confirmErrorToast={!offerSaveAll || newWindowFirst}
        confirmDisabled={!newWindowFirst && offerSaveAll && saves.busy}
        // Save, Launch and Cancel do not fit one row of the default width.
        size="lg"
        secondaryActions={revert || newWindowFirst ? [saveFirst] : [saveFirst, newWindow]}
        alternateAction={newWindowFirst ? replace : offerSaveAll ? discardAction : undefined}
        testIdBase="confirm-launch-workspace"
        data-testid="confirm-launch-workspace-dialog"
        moreBelowRows=".close-loss__row"
        onConfirm={newWindowFirst ? handleNewWindow : offerSaveAll ? handleSaveAll : handleConfirm}
        onCancel={() => setPending(null)}
      >
        {pending.loss.rows.sessions.length + editors.length > 0 && (
          <CloseLossList
            caption={`If you ${revert ? "revert" : "launch"} ${quoteName(pending.name)}:`}
            sessions={pending.loss.rows.sessions}
            editors={editors}
            action="close"
            saves={saves}
            spaced
            onShowEditor={(tabId) => {
              setPending(null);
              showEditorTab(tabId);
            }}
          />
        )}
      </ConfirmDialog>
      {saving && saveFlow.dialogs}
    </>
  );
}

/** Swallow {@link SavesIncompleteError}: the loss rows show what failed. */
function ignoreIncompleteSaves(err: unknown): void {
  if (!(err instanceof SavesIncompleteError)) throw err;
}

/**
 * What a revert says (#9152): the workspace reopens as saved, and how many
 * sessions end, or that the changes to the open tabs are lost.
 */
function revertMessage(name: string, liveCount: number): string {
  const ends =
    liveCount === 0
      ? "The changes to the open tabs are lost."
      : `Ends ${liveCount} session${liveCount === 1 ? "" : "s"}.`;
  return `Reopen ${quoteName(name)} as saved. ${ends}`;
}

/** The title: what kind of loss the launch brings. */
function launchTitle(loss: LayoutLoss, dirtyCount: number): string {
  if (loss.liveCount > 0 && dirtyCount > 0) return "End sessions and discard changes?";
  if (dirtyCount > 0) return "Discard unsaved changes?";
  return "Close live sessions?";
}
