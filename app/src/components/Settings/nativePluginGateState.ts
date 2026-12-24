/**
 * The last known state of the global "Enable native plugins" switch (#8402).
 *
 * The switch is not part of `AppSettings`: the backend keeps it with the
 * native-plugin trust acknowledgments. Its "Default" / "Reset to default"
 * marker and the Settings search's "changed" filter both read it from here
 * (through `currentSettingDefaultContext`), so they cannot disagree.
 * Settings ▸ Plugins publishes each state it loads; the "changed" filter loads
 * it when the Plugins page has not been opened yet.
 */
import { useSyncExternalStore } from "react";
import { getNativePluginTrust } from "@/services/api";
import type { NativePluginTrust } from "@/types/plugin";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";

let enabled = false;
const listeners = new Set<() => void>();

/** Whether native plugins are on, as last loaded; off until loaded. */
export function knownNativePluginsEnabled(): boolean {
  return enabled;
}

/** Record the switch's state as the backend reported it. */
export function publishNativePluginsEnabled(next: boolean): void {
  if (next === enabled) return;
  enabled = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The switch's last known state, re-rendering when it changes. */
export function useKnownNativePluginsEnabled(): boolean {
  return useSyncExternalStore(subscribe, knownNativePluginsEnabled, knownNativePluginsEnabled);
}

/**
 * Fetch the native-plugin trust state and publish its switch (#8452). An empty
 * answer is the default state: native plugins off, nothing trusted, so it
 * resolves `null` and publishes "off". A failed request rejects; the last known
 * state is kept.
 */
export async function fetchNativePluginTrust(): Promise<NativePluginTrust | null> {
  const trust = (await getNativePluginTrust()) ?? null;
  publishNativePluginsEnabled(trust?.enabled ?? false);
  return trust;
}

/** Load the switch's state from the backend; a failure keeps the last known state. */
export async function loadNativePluginsEnabled(): Promise<void> {
  try {
    await fetchNativePluginTrust();
  } catch (err) {
    frontendLog(
      "native_plugin_gate",
      `failed to load the native-plugin switch: ${errorMessage(err)}`
    );
  }
}
