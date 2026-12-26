import { Keyboard, Radio } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { getActiveTab } from "@/store/layoutHelpers";
import { useBroadcastRoles } from "@/store/useBroadcastRoles";
import { Button, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { t, tf } from "@/i18n/catalog";
import { TerminalPaneNotice } from "./TerminalPaneNotice";

/** Props for {@link BroadcastTargetNotice}. */
interface BroadcastTargetNoticeProps {
  tabId: string;
}

/**
 * The pane notice on a focused broadcast target (#9114). Input is broadcast
 * only from the source, so typing in a target reaches that one terminal. While
 * the window's active tab is a member that is not the source, this says so:
 * "Broadcast is typed from “source”. What you type here goes to this terminal
 * only." with **Type from here** (makes this tab the source) and **Stop
 * broadcast**. It is not dismissable: the actions resolve it.
 */
export function BroadcastTargetNotice({ tabId }: BroadcastTargetNoticeProps) {
  // Only the focused tab reads the broadcast roles; every other slot stays idle.
  const focused = useAppStore((s) => getActiveTab(s)?.id === tabId);
  return focused ? <FocusedBroadcastTargetNotice tabId={tabId} /> : null;
}

/** The notice body for the focused tab: shown when it is a broadcast target. */
function FocusedBroadcastTargetNotice({ tabId }: BroadcastTargetNoticeProps) {
  const roles = useBroadcastRoles();
  const setBroadcastSource = useAppStore((s) => s.setBroadcastSource);
  const stopBroadcast = useAppStore((s) => s.stopBroadcast);

  const role = roles.roleOf(tabId);
  if (role !== "target" && role !== "target-offline") return null;

  return (
    <TerminalPaneNotice
      variant="broadcast-target"
      tone="broadcast"
      data-testid="broadcast-target-notice"
      icon={<Radio size={PANE_NOTICE_ICON_SIZE} />}
      heading={tf("broadcast.notice.heading", { source: roles.sourceTitle })}
      subheading={t("broadcast.notice.detail")}
      announce="polite"
      // The user may be typing in this terminal: keep focus there.
      autoFocusPrimaryAction={false}
      actions={
        <>
          <Button
            variant="primary"
            size="sm"
            icon={<Keyboard size={ICON_SIZE.sm} />}
            onClick={() => setBroadcastSource(tabId)}
            data-testid="broadcast-target-type-here"
          >
            {t("broadcast.notice.typeHere")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<MEANING_ICONS.stop size={ICON_SIZE.sm} />}
            onClick={stopBroadcast}
            data-testid="broadcast-target-stop"
          >
            {t("broadcast.notice.stop")}
          </Button>
        </>
      }
    />
  );
}
