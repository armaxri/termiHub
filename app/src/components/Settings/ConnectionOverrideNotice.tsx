import { useId, useState } from "react";
import { Network } from "lucide-react";

import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf, type MessageId } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import {
  useConnectionsOverriding,
  type ConnectionOverridableKey,
  type ConnectionOverride,
} from "@/store/connectionOverrides";
import "./ConnectionOverrideNotice.css";

interface ConnectionOverrideNoticeProps {
  /** The per-connection terminal option that overrides this global setting. */
  optionKey: ConnectionOverridableKey;
}

/** The visible name of an overriding connection; an agent's names its agent. */
function overrideName(o: ConnectionOverride): string {
  return o.kind === "agent"
    ? tf("settings.connectionOverride.onAgent", { name: o.name, agent: o.agentName })
    : o.name;
}

/**
 * "N connections use their own font size and keep it" (#7894). Shown under a
 * global terminal setting while at least one saved connection, local or on a
 * remote agent, sets its own value; "Show" lists them one per row, each a link
 * that opens its editor (#8453).
 * The sibling of {@link import("./WorkspaceOverrideNotice").WorkspaceOverrideNotice}.
 */
export function ConnectionOverrideNotice({ optionKey }: ConnectionOverrideNoticeProps) {
  const overriding = useConnectionsOverriding(optionKey);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const openAgentDefinitionEditorTab = useAppStore((s) => s.openAgentDefinitionEditorTab);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();

  if (overriding.length === 0) return null;

  const setting = t(`settings.connectionOverride.setting.${optionKey}` as MessageId);
  const text =
    overriding.length === 1
      ? tf("settings.connectionOverride.one", { setting })
      : tf("settings.connectionOverride.many", { count: overriding.length, setting });

  const openEditor = (o: ConnectionOverride) => {
    if (o.kind === "agent") openAgentDefinitionEditorTab(o.agentId, o.id);
    else openConnectionEditorTab(o.id);
  };

  return (
    <div className="connection-override-notice" data-testid={`connection-override-${optionKey}`}>
      <div className="connection-override-notice__row">
        <Network
          className="connection-override-notice__icon"
          size={ICON_SIZE.xs}
          aria-hidden="true"
        />
        <span className="connection-override-notice__text">{text}</span>
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          aria-label={tf("settings.connectionOverride.showLabel", { setting })}
          onClick={() => setExpanded((v) => !v)}
          data-testid={`connection-override-toggle-${optionKey}`}
        >
          {t(expanded ? "settings.connectionOverride.hide" : "settings.connectionOverride.show")}
        </Button>
      </div>
      {expanded && (
        <ul
          id={listId}
          className="connection-override-notice__list"
          aria-label={tf("settings.connectionOverride.listLabel", { setting })}
          data-testid={`connection-override-list-${optionKey}`}
        >
          {overriding.map((o) => {
            const name = overrideName(o);
            return (
              <li key={o.kind === "agent" ? `${o.agentId}/${o.id}` : o.id}>
                <Button
                  variant="link"
                  size="xs"
                  aria-label={tf("settings.connectionOverride.openLabel", { name })}
                  onClick={() => openEditor(o)}
                  data-testid={`connection-override-open-${o.id}`}
                >
                  {name}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
