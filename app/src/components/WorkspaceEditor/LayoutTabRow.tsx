import { useEffect, useState } from "react";
import { X, type LucideIcon } from "lucide-react";
import { Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
import { TreeRowMark } from "@/components/Sidebar/TreeListRow";
import { blockedMark, WARNING_TONE } from "@/components/Sidebar/wordMark";
import { nonTerminalTabIcon } from "@/components/Terminal/Tab";
import { networkToolIcon } from "@/components/NetworkTools/networkToolIcon";
import { ConnectionIcon } from "@/utils/connectionIcons";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { deletedConnectionLabel } from "@/utils/deletedConnection";
import { getBasename } from "@/utils/paths";
import { getWorkspaceLeaves } from "@/utils/workspaceLayout";
import { useSavedConnection } from "@/hooks/useSavedConnection";
import { useAgentDefinition } from "@/hooks/useAgentDefinition";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { resolveImportTrust } from "@/services/workspaceImportTrust";
import { t } from "@/i18n/catalog";
import type { ConnectionConfig, NetworkTool } from "@/types/terminal";
import type { WorkspaceLayoutNode, WorkspaceTabDef } from "@/types/workspace";

/**
 * The glyph a non-terminal workspace tab opens with: the one its tab draws in
 * the tab bar (`nonTerminalTabIcon`), so a saved tab looks like the open one.
 * `null` for a tab that opens a connection (terminal, remote desktop, file
 * browser), which draws its connection's glyph.
 */
export function workspaceTabKindIcon(tab: WorkspaceTabDef): LucideIcon | null {
  switch (tab.kind) {
    case "editor":
      return nonTerminalTabIcon("editor");
    case "transfer-view":
      return nonTerminalTabIcon("transfer-view");
    case "network-tool":
      return networkToolIcon(tab.networkTool?.tool as NetworkTool | undefined);
    default:
      return null;
  }
}

/** Whether a tab still waits for its imported command or connection to be confirmed. */
function isHeldTab(tab: WorkspaceTabDef): boolean {
  return !!tab.pendingInitialCommand || (!!tab.inlineConfigUnconfirmed && !!tab.inlineConfig);
}

/**
 * The tabs of `layout` an import holds until they are confirmed on this machine
 * (#4434), by identity: a held command or inline connection this machine's
 * allowlist already confirms is not held. Empty until the confirmations are
 * read, so a confirmed tab never shows the mark for a moment.
 */
export function useHeldTabs(layout: WorkspaceLayoutNode): ReadonlySet<WorkspaceTabDef> {
  const allowlist = useProjectedSettings().workspaceImportAllowlist;
  const [held, setHeld] = useState<{
    layout: WorkspaceLayoutNode;
    tabs: ReadonlySet<WorkspaceTabDef>;
  } | null>(null);

  useEffect(() => {
    const tabs = getWorkspaceLeaves(layout).flatMap((leaf) => leaf.tabs);
    if (!tabs.some(isHeldTab)) {
      setHeld({ layout, tabs: new Set() });
      return;
    }
    let cancelled = false;
    void resolveImportTrust([{ name: "", layout }], allowlist).then(([group]) => {
      if (cancelled || !group) return;
      // The resolved layout has the same shape: its tabs line up with these.
      const resolved = getWorkspaceLeaves(group.layout).flatMap((leaf) => leaf.tabs);
      setHeld({
        layout,
        tabs: new Set(tabs.filter((_, i) => resolved[i] && isHeldTab(resolved[i]))),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [layout, allowlist]);

  return held?.layout === layout ? held.tabs : EMPTY;
}

const EMPTY: ReadonlySet<WorkspaceTabDef> = new Set();

/** Props of {@link LayoutTabRow}. */
interface LayoutTabRowProps {
  tab: WorkspaceTabDef;
  /** The import holds it until it is confirmed on this machine. */
  held: boolean;
  onRemove: () => void;
  removeTestId: string;
  testId: string;
}

/**
 * One tab of a layout designer panel (#8544), drawn like the tab it opens: its
 * kind's or its connection's glyph, its title, the connection's name in muted
 * text when the title differs, and the row marks the sidebar uses for a deleted
 * connection (the broken link) and for a tab an import holds (Blocked).
 */
export function LayoutTabRow({ tab, held, onRemove, removeTestId, testId }: LayoutTabRowProps) {
  const saved = useSavedConnection(tab.connectionRef);
  const agentDef = useAgentDefinition(tab.agentRef?.agentId, tab.agentRef?.definitionId);
  const gone = !!tab.connectionRef && !saved && !tab.inlineConfig;
  const KindIcon = workspaceTabKindIcon(tab);

  const connectionName = saved?.name ?? agentDef?.name;
  const title =
    tab.title ??
    connectionName ??
    (tab.editor?.filePath ? getBasename(tab.editor.filePath) : undefined) ??
    (gone && tab.connectionRef ? deletedConnectionLabel(tab.connectionRef) : undefined) ??
    t("workspace.layout.inlineConnection");
  const detail = connectionName && connectionName !== title ? connectionName : undefined;

  let glyph;
  if (KindIcon) {
    glyph = <KindIcon size={ICON_SIZE.sm} aria-hidden data-testid={`${testId}-glyph`} />;
  } else if (gone) {
    // Its type went with the connection: the terminal pane it would open.
    glyph = (
      <MEANING_ICONS.terminal size={ICON_SIZE.sm} aria-hidden data-testid={`${testId}-glyph`} />
    );
  } else {
    const config: ConnectionConfig | undefined = saved
      ? saved.config
      : agentDef
        ? ({
            type: "remote-session",
            config: { ...agentDef.config, sessionType: agentDef.sessionType },
          } as ConnectionConfig)
        : (tab.inlineConfig as ConnectionConfig | undefined);
    glyph = config ? (
      <ConnectionIcon
        config={config}
        customIcon={(saved ?? agentDef)?.icon}
        iconColor={(saved ?? agentDef)?.iconColor}
        iconEmoji={(saved ?? agentDef)?.iconEmoji}
        size={ICON_SIZE.sm}
        testId={`${testId}-glyph`}
      />
    ) : (
      <MEANING_ICONS.terminal size={ICON_SIZE.sm} aria-hidden data-testid={`${testId}-glyph`} />
    );
  }

  return (
    <div className="layout-tab" data-testid={testId}>
      <span className="layout-tab__glyph">{glyph}</span>
      <span className="layout-tab__name">
        <CutName text={title} tooltip />
      </span>
      {detail && (
        <span className="layout-tab__detail">
          <CutName text={detail} tooltip />
        </span>
      )}
      {gone && tab.connectionRef && (
        <TreeRowMark
          text={`${deletedConnectionLabel(tab.connectionRef)} · ${t("workspace.layout.tabGone")}`}
          tone={WARNING_TONE}
          testId={`${testId}-gone`}
        >
          <MEANING_ICONS.connectionGone size={ICON_SIZE.xs} aria-hidden="true" />
        </TreeRowMark>
      )}
      {held && (
        <TreeRowMark {...blockedMark(t("workspace.layout.tabHeld"))} testId={`${testId}-held`} />
      )}
      <Tooltip content={t("workspace.layout.removeTab")} side="top">
        <button
          className="layout-tab__remove"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          aria-label={t("workspace.layout.removeTab")}
          data-testid={removeTestId}
        >
          <X size={ICON_SIZE.xs} />
        </button>
      </Tooltip>
    </div>
  );
}
