import { useCallback, useMemo } from "react";
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import type { SavedConnection } from "@/types/connection";
import type { ConnectionConfig } from "@/types/terminal";
import {
  hostQueryConfig,
  parseHostQuery,
  parseQuickConnect,
  quickConnectConfig,
  type HostQuery,
} from "@/utils/quickConnect";
import { sessionHistoryTitle } from "@/utils/sessionHistoryTitle";
import { useConnectSavedConnection } from "./useConnectSavedConnection";

/**
 * Open a connection that is not saved (#8467): Recent's quick connect and its
 * rows, and the Connections search's "Connect to <host>". It reuses the
 * credential-aware saved-connection flow with a synthetic connection, so SSH
 * password / passphrase prompts and stored credentials work exactly as they
 * do from the Connections tree.
 */
export function useOpenUnsavedConnection(): (
  config: ConnectionConfig,
  name: string
) => Promise<void> {
  const { connect } = useConnectSavedConnection();
  return useCallback(
    async (config: ConnectionConfig, name: string) => {
      const synthetic: SavedConnection = { id: "", name, config, folderId: null };
      try {
        await connect(synthetic);
      } catch (err) {
        toast.failure({ title: `Couldn't connect`, reason: err });
      }
    },
    [connect]
  );
}

/** What a search that reads as a host offers (#6685, #8467). */
export interface HostQueryActions {
  /** The host the search names, or `null` when it does not read as one. */
  hostQuery: HostQuery | null;
  /** Quick connect over SSH to it, as Recent's "Quick connect…" does. */
  connect: () => void;
  /** Open the connection editor with its host, user and port filled in. */
  saveAsNew: () => void;
}

/**
 * The one implementation of "a search that reads as a host" (#8467): the
 * command palette's "New connection to …" and the Connections search's
 * no-results "Connect to …" and "Save as new connection…". The search is a
 * host when {@link parseHostQuery} says so; the connect then parses it as
 * Recent's quick-connect field does (default user, port 22).
 */
export function useHostQueryActions(query: string): HostQueryActions {
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const defaultUser = useProjectedSettings().defaultUser;
  const openUnsaved = useOpenUnsavedConnection();
  const hostQuery = useMemo(() => parseHostQuery(query), [query]);

  const connect = useCallback(() => {
    if (!hostQuery) return;
    const target = parseQuickConnect(query, defaultUser);
    if (!target) return;
    const config = quickConnectConfig(target);
    void openUnsaved(config, sessionHistoryTitle("ssh", config));
  }, [hostQuery, query, defaultUser, openUnsaved]);

  const saveAsNew = useCallback(() => {
    if (!hostQuery) return;
    openConnectionEditorTab("new", null, undefined, hostQueryConfig(hostQuery));
  }, [hostQuery, openConnectionEditorTab]);

  return { hostQuery, connect, saveAsNew };
}
