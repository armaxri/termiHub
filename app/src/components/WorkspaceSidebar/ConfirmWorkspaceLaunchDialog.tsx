import { useState } from "react";
import { ConfirmDialog } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { joinWords, quoteName } from "@/utils/joinWords";
import { layoutLossParts, type LayoutLoss } from "@/utils/layoutReplaceGuard";
import type { PendingWorkspaceLaunch } from "@/store/slices/layoutPersistenceSlice";
import { useSaveCurrentWorkspace } from "./useSaveCurrentWorkspace";

/**
 * App-level confirmation shown before a workspace launch replaces the layout
 * while it would end live sessions or discard unsaved editors (#8542). Renders
 * the store's `pendingWorkspaceLaunch`, raised by `requestLaunchWorkspace` —
 * the one guarded entry point the sidebar, command palette and forwarded
 * `--workspace` all call — so no launch path can skip it. Renders nothing when
 * no launch is pending.
 *
 * Like the group-close confirm, the body names what is lost: "Launching
 * “sshtest” replaces your current layout. It will end 2 live sessions and
 * discard unsaved changes in “notes.md”." Besides Launch and Cancel,
 * "Save layout first…" opens the shared save-workspace flow and launches once
 * the layout is saved; cancelling the save comes back here.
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

  const handleConfirm = () => {
    setPending(null);
    void launchWorkspace(pending.id);
  };

  const handleSaveFirst = () => {
    setSaving(true);
    saveFlow.openSaveDialog();
  };

  return (
    <>
      <ConfirmDialog
        open={!saving}
        variant="danger"
        title={launchTitle(pending.loss)}
        message={launchMessage(pending.name, pending.loss)}
        confirmLabel="Launch"
        confirmVariant="danger"
        // Save, Launch and Cancel do not fit one row of the default width.
        size="lg"
        alternateAction={{ label: "Save layout first…", onClick: handleSaveFirst }}
        testIdBase="confirm-launch-workspace"
        data-testid="confirm-launch-workspace-dialog"
        onConfirm={handleConfirm}
        onCancel={() => setPending(null)}
      />
      {saving && saveFlow.dialogs}
    </>
  );
}

/** The title: what kind of loss the launch brings. */
function launchTitle(loss: LayoutLoss): string {
  const dirty = loss.dirtyNames.length > 0;
  if (loss.liveCount > 0 && dirty) return "End sessions and discard changes?";
  if (dirty) return "Discard unsaved changes?";
  return "Close live sessions?";
}

/**
 * The body, in the shared bulk-close wording (#8440): "Launching “sshtest”
 * replaces your current layout. It will stop 1 running program, end 1 other
 * live session and discard unsaved changes in “notes.md”."
 */
function launchMessage(name: string, loss: LayoutLoss): string {
  return (
    `Launching ${quoteName(name)} replaces your current layout. ` +
    `It will ${joinWords(layoutLossParts(loss))}.`
  );
}
