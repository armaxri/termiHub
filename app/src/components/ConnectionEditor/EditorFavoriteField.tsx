import { useId } from "react";
import { SettingsField } from "@/components/Settings/SettingsField";
import { Toggle } from "@/components/ui";
import { useAgentDefinitionStarred } from "@/hooks/useAgentDefinitionStarred";
import {
  toggleAgentDefinitionFavorite,
  toggleConnectionFavorite,
} from "@/utils/connectionFavorites";

/** What the editor's Favorite switch stars (#7230). */
export type EditorFavoriteTarget =
  /** A saved connection: the switch saves at once. */
  | { kind: "saved"; connectionId: string; starred: boolean }
  /** A connection saved on an agent: the switch saves at once. */
  | { kind: "agent"; agentId: string; definitionId: string }
  /** A new connection: starred when it is saved. */
  | { kind: "new"; starred: boolean; onChange: (starred: boolean) => void };

/** Props of {@link EditorFavoriteField}. */
export interface EditorFavoriteFieldProps {
  target: EditorFavoriteTarget;
}

const HINT_NEW = "Lists it under Favorites at the top of the sidebar.";
const HINT_SAVED = "Lists it under Favorites at the top of the sidebar. Saved right away.";

function FavoriteSwitch({
  starred,
  onChange,
  hint,
}: {
  starred: boolean;
  onChange: (starred: boolean) => void;
  hint: string;
}) {
  const id = useId();
  return (
    <SettingsField label="Favorite" htmlFor={id} hint={hint}>
      <Toggle
        id={id}
        checked={starred}
        onCheckedChange={onChange}
        data-testid="connection-editor-favorite"
      />
    </SettingsField>
  );
}

function AgentFavoriteSwitch({ agentId, definitionId }: { agentId: string; definitionId: string }) {
  const starred = useAgentDefinitionStarred(agentId, definitionId);
  return (
    <FavoriteSwitch
      starred={starred}
      onChange={() => toggleAgentDefinitionFavorite(agentId, definitionId)}
      hint={HINT_SAVED}
    />
  );
}

/**
 * The connection editor's Favorite switch (#7230). An existing connection is
 * starred at once, like the star on its sidebar row; a new one when it is saved.
 */
export function EditorFavoriteField({ target }: EditorFavoriteFieldProps) {
  if (target.kind === "agent") {
    return <AgentFavoriteSwitch agentId={target.agentId} definitionId={target.definitionId} />;
  }
  if (target.kind === "saved") {
    const { connectionId } = target;
    return (
      <FavoriteSwitch
        starred={target.starred}
        onChange={() => void toggleConnectionFavorite(connectionId)}
        hint={HINT_SAVED}
      />
    );
  }
  return <FavoriteSwitch starred={target.starred} onChange={target.onChange} hint={HINT_NEW} />;
}
