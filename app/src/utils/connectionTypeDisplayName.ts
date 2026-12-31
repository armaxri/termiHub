import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import type { ConnectionTypeInfo } from "@/types/generated/ConnectionTypeInfo";
import { connectTypeLabel } from "./connectStages";

/**
 * Display name of a registered connection type (e.g. `"Telnet"` for
 * `"telnet"`), or `undefined` when the type is not registered.
 *
 * Used to title the connect-time password prompt after the real transport
 * (#5617), so a telnet or VNC password is never presented as an SSH one.
 */
export function connectionTypeDisplayName(typeId: string): string | undefined {
  return useAppStore.getState().connectionTypes.find((t) => t.typeId === typeId)?.displayName;
}

/**
 * A connection type's own name ("SSH", "Local shell", a plugin's display
 * name), sentence case like the rest (#6183): the registry's, else the shared
 * label, never the raw id (#8737). The one name a connection's kind goes by
 * wherever it is shown as a word: the palette, the connection pickers, the
 * close and launch loss lists and fleet onboarding (#9945).
 *
 * A connection without a type (an old or hand-edited file, a half-loaded row)
 * names nothing: `""`, so the caller shows no kind rather than a made-up one.
 */
export function connectionTypeName(
  types: readonly Pick<ConnectionTypeInfo, "typeId" | "displayName">[],
  typeId: string | null | undefined
): string {
  if (!typeId) return "";
  return types.find((ct) => ct.typeId === typeId)?.displayName ?? connectTypeLabel(typeId);
}

/** {@link connectionTypeName} over the live registry in the store. */
export function useConnectionTypeName(): (typeId: string | null | undefined) => string {
  const types = useAppStore((s) => s.connectionTypes);
  return useCallback(
    (typeId: string | null | undefined) => connectionTypeName(types, typeId),
    [types]
  );
}
