import { useState } from "react";
import { ConfirmDialog } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { quoteName } from "@/utils/joinWords";
import type { LayoutLoss } from "@/utils/layoutReplaceGuard";
import type { PendingWorkspaceLaunch } from "@/store/slices/layoutPersistenceSlice";
import { CloseLossList } from "@/components/Terminal/CloseLossList";
import { useCloseLossSaves } from "@/components/Terminal/useCloseLossSaves";
import { SavesIncompleteError, saveAllLabel } from "@/components/Terminal/closeLossSaveAll";
import { useSaveCurrentWorkspace } from "./useSaveCurrentWorkspace";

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

  const offerSaveAll = editors.length > 0;
  const launchAction = { label: "Launch", variant: "danger" as const, onClick: handleConfirm };

  return (
    <>
      <ConfirmDialog
        open={!saving}
        variant="danger"
        title={launchTitle(pending.loss, editors.length)}
        message={`Launching ${quoteName(pending.name)} replaces your current layout and loses what's marked below.`}
        // With unsaved editors, saving them is the safe primary and Launch the
        // red choice beside it (#9148).
        confirmLabel={offerSaveAll ? saveAllLabel("launch") : "Launch"}
        confirmVariant={offerSaveAll ? "primary" : "danger"}
        confirmErrorToast={!offerSaveAll}
        confirmDisabled={offerSaveAll && saves.busy}
        // Save, Launch and Cancel do not fit one row of the default width.
        size="lg"
        secondaryActions={[
          {
            label: "Save layout first…",
            onClick: handleSaveFirst,
            testId: "confirm-launch-workspace-save-layout",
          },
        ]}
        alternateAction={offerSaveAll ? launchAction : undefined}
        testIdBase="confirm-launch-workspace"
        data-testid="confirm-launch-workspace-dialog"
        moreBelowRows=".close-loss__row"
        onConfirm={offerSaveAll ? handleSaveAll : handleConfirm}
        onCancel={() => setPending(null)}
      >
        <CloseLossList
          caption={`If you launch ${quoteName(pending.name)}:`}
          sessions={pending.loss.rows.sessions}
          editors={editors}
          action="close"
          saves={saves}
          spaced
        />
      </ConfirmDialog>
      {saving && saveFlow.dialogs}
    </>
  );
}

/** The title: what kind of loss the launch brings. */
function launchTitle(loss: LayoutLoss, dirtyCount: number): string {
  if (loss.liveCount > 0 && dirtyCount > 0) return "End sessions and discard changes?";
  if (dirtyCount > 0) return "Discard unsaved changes?";
  return "Close live sessions?";
}
