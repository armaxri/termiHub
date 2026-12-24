/**
 * The connection types as prose (#8469). The first-run copy used to list
 * "SSH, serial, Telnet and local shell" by hand, so RDP, VNC, FTP, Docker and
 * WSL read as unsupported. The list now comes from the connection-type
 * registry, the one place that knows what this build can save.
 */

import type { ConnectionTypeInfo } from "@/types/generated/ConnectionTypeInfo";
import { useAppStore } from "@/store/appStore";
import { joinWords } from "./joinWords";

/** Test doubles the backend registers in mock builds: never named to a user. */
const MOCK_TYPE = /(^|[-:])mock([-:]|$)/u;

/**
 * A type's display name as a word in a sentence: a sentence-case label
 * (`Serial port`, `Local shell`) loses its capital, a name (`Docker`) or an
 * acronym (`SSH`, `Metrics API`) keeps it.
 */
export function connectionTypeWord(displayName: string): string {
  const [first, ...rest] = displayName.trim().split(/\s+/u);
  if (!first) return "";
  const sentenceCase =
    rest.length > 0 &&
    rest.every((word) => word === word.toLowerCase()) &&
    first.slice(1) === first.slice(1).toLowerCase();
  return sentenceCase
    ? `${first[0].toLowerCase()}${first.slice(1)} ${rest.join(" ")}`
    : displayName;
}

/**
 * The registered types as one list for prose, in registry order: `local
 * shell, serial port, SSH, Telnet, Docker, FTP, VNC and RDP`. Empty while the
 * registry has not loaded.
 */
export function connectionTypesList(
  types: readonly Pick<ConnectionTypeInfo, "typeId" | "displayName">[]
): string {
  const words = types
    .filter((type) => !MOCK_TYPE.test(type.typeId))
    .map((type) => connectionTypeWord(type.displayName))
    .filter(Boolean);
  return joinWords([...new Set(words)]);
}

/** The registered types as prose ({@link connectionTypesList}), live from the store. */
export function useConnectionTypesList(): string {
  return useAppStore((s) => connectionTypesList(s.connectionTypes));
}
