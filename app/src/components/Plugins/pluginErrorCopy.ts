import type { InstalledPlugin } from "@/types/plugin";
import { pluginDotState } from "./pluginPresentation";

/**
 * The kind of a plugin's load or manifest failure (#9976), read from the
 * host's message. `unknown` is any failure without a curated wording.
 */
export type PluginErrorKind =
  | "invalidManifest"
  | "wrongPlatform"
  | "filesChanged"
  | "missingFiles"
  | "untrustedPublisher"
  | "builtForOtherVersion"
  | "startupFailed"
  | "runnerUnavailable"
  | "accessMismatch"
  | "incompatible"
  | "unknown";

/**
 * Why a plugin failed, in plain words (#9976): the lead says what it means for
 * the user, the next step what to do, and the host's raw text stays behind
 * Details for plugin authors. The plugin page's callout and its sidebar row's
 * reason line both lead with the same `lead`.
 */
export interface PluginErrorCopy {
  kind: PluginErrorKind;
  /** One plain sentence naming the plugin: "Docker Exec failed to start." */
  lead: string;
  /** What to do next, in one plain sentence. */
  nextStep: string;
  /** The host's raw message, when it said one. */
  details?: string;
}

/**
 * The host's messages by kind, matched in order (crates/core/src/plugin:
 * `HostError` in host.rs, the manifest checks in manifest.rs and manager.rs).
 * The host gives a plugin failure no typed code, so its fixed English text is
 * read, as agent update failures read an uncoded OS error (#7882).
 */
const PATTERNS: readonly [RegExp, PluginErrorKind][] = [
  // "plugin manifest declares apiVersion … built for ABI …" is a build
  // mismatch, not a broken manifest: read it before the manifest patterns.
  [
    /\babi\b|required symbol|toolchain|failed to open plugin library|no `terminalBackend\.libraries` map|rebuild/i,
    "builtForOtherVersion",
  ],
  [/not available for this platform/i, "wrongPlatform"],
  [
    /integrity check|changed while it was being loaded|install record|signature re-verification|no expected digest/i,
    "filesChanged",
  ],
  [/no backend library found|failed to hash native plugin library/i, "missingFiles"],
  [/publisher key that is not trusted/i, "untrustedPublisher"],
  [/plugin runner .* could not be started/i, "runnerUnavailable"],
  [/plugin permission check failed/i, "accessMismatch"],
  [/plugin initialization failed|plugin panicked/i, "startupFailed"],
  [/manifest/i, "invalidManifest"],
];

/** The lead and the next step of each kind, for a plugin named `name`. */
function wording(kind: PluginErrorKind, name: string): Omit<PluginErrorCopy, "kind" | "details"> {
  switch (kind) {
    case "invalidManifest":
      return {
        lead: `${name} can't be switched on because its package is invalid.`,
        nextStep: "Uninstall it or install a fixed version.",
      };
    case "wrongPlatform":
      return {
        lead: `${name} doesn't run on this computer's system.`,
        nextStep: "Install a version made for this system, or ask its author for one.",
      };
    case "filesChanged":
      return {
        lead: `${name}'s files changed after it was installed, so it was not started.`,
        nextStep: "Reinstall it from a source you trust.",
      };
    case "missingFiles":
      return {
        lead: `Some of ${name}'s files are missing.`,
        nextStep: "Reinstall it.",
      };
    case "untrustedPublisher":
      return {
        lead: `${name} comes from a publisher you have not trusted, so it was not started.`,
        nextStep: "Reinstall it and confirm its publisher, or uninstall it.",
      };
    case "builtForOtherVersion":
      return {
        lead: `${name} was built for a different version of termiHub.`,
        nextStep: "Install an updated version of it, or ask its author for one.",
      };
    case "startupFailed":
      return {
        lead: `${name} stopped with an error while starting.`,
        nextStep: "Retry. If it keeps failing, ask its author.",
      };
    case "runnerUnavailable":
      return {
        lead: `termiHub couldn't start the helper that runs ${name}.`,
        nextStep: "Restart termiHub. If it keeps failing, reinstall termiHub.",
      };
    case "accessMismatch":
      return {
        lead: `${name} asks for access that doesn't match what it does, so it was not started.`,
        nextStep: "Install a fixed version, or ask its author for one.",
      };
    case "incompatible":
      return {
        lead: `${name} does not work with this version of termiHub.`,
        nextStep: "Install an updated version of it, or ask its author for one.",
      };
    case "unknown":
      return {
        lead: `${name} failed to start.`,
        nextStep: "Retry. If it keeps failing, uninstall it or ask its author.",
      };
  }
}

/** The kind of a failed plugin's message. */
function errorKind(
  state: InstalledPlugin["state"],
  raw: string | undefined,
  invalidManifest: boolean
): PluginErrorKind {
  if (invalidManifest) return "invalidManifest";
  const matched = raw ? PATTERNS.find(([pattern]) => pattern.test(raw))?.[1] : undefined;
  if (matched) return matched;
  return state === "incompatible" ? "incompatible" : "unknown";
}

/**
 * Why a failed or incompatible plugin does not run, in plain words (#9976),
 * or `null` for a plugin that did not fail. Known load and manifest failures
 * get their own lead and next step; any other failure a generic plain lead.
 * The raw host text is always kept as `details`.
 */
export function pluginErrorCopy(
  plugin: Pick<InstalledPlugin, "state" | "errorMessage" | "invalidManifest"> & {
    manifest: Pick<InstalledPlugin["manifest"], "name">;
  }
): PluginErrorCopy | null {
  if (pluginDotState(plugin.state) !== "error") return null;
  const raw = plugin.errorMessage?.trim() || undefined;
  const kind = errorKind(plugin.state, raw, plugin.invalidManifest === true);
  return { kind, ...wording(kind, plugin.manifest.name), details: raw };
}
