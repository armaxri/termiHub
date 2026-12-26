import type { RowReason, RowReasonStep } from "@/components/Sidebar/RowReasonLine";
import {
  FRONTEND_PLUGIN_GATE_ANCHOR,
  NATIVE_PLUGIN_GATE_ANCHOR,
  nativePluginTrustAnchor,
} from "@/components/Settings/settingsAnchors";
import type { InstalledPlugin } from "@/types/plugin";
import {
  pluginCrashed,
  pluginDotState,
  pluginGateWait,
  pluginGateWaitCopy,
  pluginOffReason,
  type PluginGateWait,
} from "./pluginPresentation";

/**
 * A next step of a plugin row's reason line (#9055): open the switch or trust
 * step in Settings ▸ Plugins, retry it, or show its detail panel.
 */
export type PluginReasonStepId = "openSettings" | "retry" | "details";

/**
 * The Settings ▸ Plugins section a held-back plugin's fix opens (#6922): the
 * native switch, the plugin's trust row, or the frontend switch. The row's
 * reason line and the detail panel's button open the same one (#9055).
 */
export function pluginGateSection(wait: PluginGateWait, pluginId: string): string {
  switch (wait) {
    case "nativeOff":
      return NATIVE_PLUGIN_GATE_ANCHOR;
    case "nativeUntrusted":
      return nativePluginTrustAnchor(pluginId);
    case "frontendOff":
      return FRONTEND_PLUGIN_GATE_ANCHOR;
  }
}

/**
 * The reason line under a plugin row (#9055), the shared `RowReasonLine` of
 * agents, services and monitors: why a blocked, failed or crashed plugin does
 * not run, readable without hovering, with the step that fixes it first. A
 * plugin held back by a switch or trust step opens that step; a failed or
 * crashed one retries; anything else shows its detail panel. `null` for a
 * plugin that is on, or one the user switched off: it stays one line, as a
 * service the user stopped.
 *
 * `offReason` is the host's raw `autoDisabledReason` ("Disabled after 3
 * crashes"), `undefined` when the user switched it off.
 */
export function pluginRowReason(
  plugin: Pick<InstalledPlugin, "manifest" | "state" | "errorMessage" | "invalidManifest">,
  frontendPluginsEnabled: boolean,
  offReason: string | undefined
): RowReason<PluginReasonStepId> | null {
  type Step = RowReasonStep<PluginReasonStepId>;
  const { name } = plugin.manifest;
  // A manifest that no longer validates can never be switched on (#4392).
  const canRetry = plugin.invalidManifest !== true;
  const details: Step = { id: "details", label: "Show details" };
  const retry: Step = { id: "retry", label: "Retry" };

  const wait = pluginGateWait(plugin, frontendPluginsEnabled);
  if (wait) {
    const copy = pluginGateWaitCopy(wait, name);
    // Amber, as its "Blocked" mark: it is held back, not broken (#8200).
    return { text: copy.why, steps: [{ id: "openSettings", label: copy.action }], tone: "warning" };
  }

  const state = plugin.state;
  if (pluginDotState(state) === "error") {
    const said = plugin.errorMessage?.trim();
    const text =
      said ||
      (state === "incompatible"
        ? `${name} does not work with this version of termiHub.`
        : `${name} failed to start.`);
    // Retrying an incompatible plugin cannot help: its page says why.
    const lead = state === "error" && canRetry ? retry : details;
    return { text, steps: [lead], tone: "error" };
  }

  const reason = pluginOffReason(offReason);
  if (!reason) return null;
  if (pluginCrashed(state, reason)) {
    return {
      text: reason,
      steps: [canRetry ? retry : details],
      tone: "error",
    };
  }
  // Switched off by the host for another reason: its page says the rest.
  return { text: reason, steps: [details], tone: "info" };
}
