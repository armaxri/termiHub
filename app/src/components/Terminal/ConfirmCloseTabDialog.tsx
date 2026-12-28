import { ConfirmDialog } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { getLayoutRenderTree } from "@/store/layoutSelectors";
import { getAllLeaves } from "@/utils/panelTree";
import { continueTabClose } from "@/utils/tabCloseFlow";
import { quoteName } from "@/utils/joinWords";
import { UnsavedTabCloseDialog } from "./UnsavedTabCloseDialog";

/**
 * Confirmation dialog the close-tab and close-tab-group keyboard shortcuts
 * raise.
 *
 * - `tab` — a dirty tab whose editor has no prompt of its own (#4410). It shows
 *   the tab X's {@link UnsavedTabCloseDialog} (loss list, "Save and close",
 *   "Discard changes"; #9920), so both close paths share one dialog. A clean
 *   tab never lands here: the shortcut runs the shared close decision
 *   (`tabCloseFlow.ts`, #5189), which confirms only a live or persistent
 *   session, with the same dialogs as the tab X. Saving or discarding
 *   continues that decision, so a dirty live tab is still asked about its
 *   session.
 * - `tab-group` — the plain group confirm, while the
 *   `settings.closeLiveSessionConfirm` choice asks for shortcut closes.
 *
 * Reads `pendingShortcutCloseConfirm` from the store; renders nothing when
 * no request is pending. Cancel (Esc, backdrop click, button) clears the
 * request and leaves the tab or group open.
 */
export function ConfirmCloseTabDialog() {
  const request = useAppStore((s) => s.pendingShortcutCloseConfirm);
  const setRequest = useAppStore((s) => s.setPendingShortcutCloseConfirm);
  const closeTab = useAppStore((s) => s.closeTab);
  const closeTabGroup = useAppStore((s) => s.closeTabGroup);

  if (!request) return null;

  const handleCancel = () => setRequest(null);

  if (request.kind === "tab") {
    const handleClose = () => {
      setRequest(null);
      const tab = getAllLeaves(getLayoutRenderTree())
        .find((p) => p.id === request.panelId)
        ?.tabs.find((t) => t.id === request.tabId);
      if (tab) continueTabClose(tab, request.panelId, "shortcut");
      else closeTab(request.tabId, request.panelId);
    };
    return (
      <UnsavedTabCloseDialog
        key={request.tabId}
        tab={{ id: request.tabId, title: request.label }}
        onClose={handleClose}
        onCancel={handleCancel}
      />
    );
  }

  const handleConfirm = () => {
    setRequest(null);
    closeTabGroup(request.tabGroupId);
  };

  return (
    <ConfirmDialog
      open
      title="Close tab group?"
      message={`Close tab group ${quoteName(request.label)} and all tabs inside it?`}
      confirmLabel="Close group"
      confirmVariant="danger"
      testIdBase="confirm-close-tab-group"
      data-testid="confirm-close-tab-dialog"
      onConfirm={handleConfirm}
      onCancel={handleCancel}
    />
  );
}
