/**
 * Unit tests for the plugin presentation helpers (#1997) — the pure mappings
 * from the plugin data model to dot state, labels, extension points, and
 * permission text used across the Plugin Manager UI.
 */
import { describe, it, expect } from "vitest";
import { Binary, Network, Puzzle, SlidersHorizontal } from "lucide-react";
import type { InstalledPlugin, PluginExtensions, PluginManifest } from "@/types/plugin";
import type { PluginTrustInfo } from "@/types/plugin";
import {
  describeFilesystemPath,
  PERMISSION_DESCRIPTIONS,
  PERMISSION_LABELS,
  extensionPoints,
  fingerprintShort,
  hasSettings,
  NATIVE_PLUGINS_DISABLED_ERROR,
  pluginDisplayState,
  pluginCrashed,
  pluginDotLabel,
  pluginOffReason,
  pluginDotState,
  pluginGateWait,
  pluginGateWaitCopy,
  pluginHasNativeCode,
  pluginInstallGateNote,
  pluginNoPermissionsText,
  pluginPermissionsHeading,
  pluginRowMarker,
  pluginRunsJavaScript,
  pluginsIndicatorCopy,
  pluginsShortCount,
  pluginTypeIcon,
  pluginTypeName,
  pluginStatusLabel,
  pluginTypeLabel,
  trustBanner,
} from "./pluginPresentation";

function manifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    id: "p",
    name: "Plugin",
    version: "1.0.0",
    author: "me",
    description: "",
    license: "MIT",
    apiVersion: "1.0",
    platforms: ["macos"],
    permissions: [],
    extensions: {},
    ...overrides,
  };
}

describe("pluginDotState", () => {
  it("maps active to enabled", () => {
    expect(pluginDotState("active")).toBe("enabled");
  });

  it("maps installed/disabled to disabled", () => {
    expect(pluginDotState("installed")).toBe("disabled");
    expect(pluginDotState("disabled")).toBe("disabled");
  });

  it("maps error and incompatible to error", () => {
    expect(pluginDotState("error")).toBe("error");
    expect(pluginDotState("incompatible")).toBe("error");
  });
});

describe("pluginStatusLabel", () => {
  it("says a plugin the host switched off after crashes apart (#8176)", () => {
    expect(pluginStatusLabel("disabled", true)).toBe("Crashed");
    expect(pluginDotLabel("installed", true)).toBe("Crashed");
    expect(pluginRowMarker("disabled", true)).toBe("Crashed");
    const reason = pluginOffReason("Disabled after 3 crashes");
    expect(reason).toBe("Switched off after 3 crashes");
    expect(pluginCrashed("disabled", reason)).toBe(true);
    expect(pluginCrashed("active", reason)).toBe(false);
    expect(pluginCrashed("disabled", undefined)).toBe(false);
    // Another reason the host switched it off is no crash.
    const damaged = pluginOffReason(
      "Disabled because the plugin state file was damaged and has been rebuilt; " +
        "re-enable it to use it again"
    );
    expect(damaged).toBe(
      "Switched off because the plugin state file was damaged and has been rebuilt; " +
        "switch it on to use it again"
    );
    expect(pluginCrashed("disabled", damaged)).toBe(false);
    expect(pluginOffReason(undefined)).toBeUndefined();
    expect(pluginOffReason("  ")).toBeUndefined();
  });

  it("labels each state", () => {
    expect(pluginStatusLabel("active")).toBe("On");
    expect(pluginStatusLabel("disabled")).toBe("Off");
    expect(pluginStatusLabel("installed")).toBe("Off");
    expect(pluginStatusLabel("error")).toBe("Error");
    expect(pluginStatusLabel("incompatible")).toBe("Incompatible");
  });
});

describe("pluginTypeLabel", () => {
  it("picks the primary extension in priority order", () => {
    const ext: PluginExtensions = {
      terminalBackend: { connectionType: "k8s", displayName: "K8s", configSchema: {} },
      theme: { themes: [] },
    };
    expect(pluginTypeLabel(ext)).toBe("terminal backend");
    expect(pluginTypeLabel({ theme: { themes: [] } })).toBe("theme");
    expect(
      pluginTypeLabel({ protocolParser: { name: "n", description: "", entryPoint: "e" } })
    ).toBe("protocol parser");
    expect(pluginTypeLabel({})).toBe("plugin");
  });
});

describe("extensionPoints", () => {
  it("enumerates each declared extension with its detail", () => {
    const points = extensionPoints({
      terminalBackend: { connectionType: "k8s-exec", displayName: "K8s", configSchema: {} },
      protocolParser: { name: "colorize", description: "", entryPoint: "e" },
      theme: { themes: [{ id: "a", name: "A", file: "a.json" }] },
    });
    expect(points.map((p) => p.key)).toEqual(["terminalBackend", "protocolParser", "theme"]);
    expect(points[0].detail).toBe("k8s-exec");
    expect(points[2].detail).toBe("1 theme");
  });

  it("returns an empty array for no extensions", () => {
    expect(extensionPoints({})).toEqual([]);
  });
});

describe("permission text", () => {
  it("has a label and description for every permission", () => {
    for (const perm of ["terminal", "network", "filesystem", "ui", "settings"] as const) {
      expect(PERMISSION_LABELS[perm]).toBeTruthy();
      expect(PERMISSION_DESCRIPTIONS[perm]).toBeTruthy();
    }
    expect(PERMISSION_LABELS.filesystem).toBe("Files");
  });
});

describe("hasSettings", () => {
  it("is false when no settings are declared", () => {
    expect(hasSettings(manifest())).toBe(false);
    expect(hasSettings(manifest({ settings: {} }))).toBe(false);
  });

  it("is true when at least one setting is declared", () => {
    expect(
      hasSettings(manifest({ settings: { ns: { type: "string", default: "", description: "" } } }))
    ).toBe(true);
  });
});

describe("pluginHasNativeCode", () => {
  it("is true for a terminalBackend (native Rust dynamic library)", () => {
    expect(
      pluginHasNativeCode({
        terminalBackend: { connectionType: "k8s", displayName: "K8s", configSchema: {} },
      })
    ).toBe(true);
  });

  it("is false for JS/JSON-only extension points", () => {
    expect(pluginHasNativeCode({ theme: { themes: [] } })).toBe(false);
    expect(
      pluginHasNativeCode({ statusBarWidget: { entryPoint: "w.js", position: "right" } })
    ).toBe(false);
    expect(pluginHasNativeCode({})).toBe(false);
  });
});

describe("JavaScript plugin access copy (#6923)", () => {
  const parser: PluginExtensions = {
    protocolParser: { name: "hex", description: "Hex", entryPoint: "parser.js" },
  };
  const widget: PluginExtensions = { statusBarWidget: { entryPoint: "w.js", position: "right" } };
  const native: PluginExtensions = {
    terminalBackend: { connectionType: "k8s", displayName: "K8s", configSchema: {} },
  };

  it("treats parsers and status-bar widgets as JavaScript", () => {
    expect(pluginRunsJavaScript(parser)).toBe(true);
    expect(pluginRunsJavaScript(widget)).toBe(true);
    expect(pluginRunsJavaScript(native)).toBe(false);
    expect(pluginRunsJavaScript({ theme: { themes: [] } })).toBe(false);
  });

  it("labels a JavaScript plugin's list as what it says it uses", () => {
    expect(pluginPermissionsHeading(parser)).toBe("What it says it uses");
    expect(pluginPermissionsHeading(native)).toBe("Requested permissions");
  });

  it("never says a JavaScript plugin requests no special permissions", () => {
    expect(pluginNoPermissionsText(widget)).not.toContain("no special permissions");
    expect(pluginNoPermissionsText(widget)).toContain("app and your connections");
    expect(pluginNoPermissionsText(native)).toBe("This plugin requests no special permissions.");
  });
});

describe("fingerprintShort", () => {
  it("truncates a long sha256 fingerprint to head…tail", () => {
    expect(fingerprintShort("sha256:ab12cd34ef56ab12cd34ef569f0e9f0e")).toBe("sha256:ab12…9f0e");
  });

  it("returns short or empty values unchanged", () => {
    expect(fingerprintShort("sha256:ab12")).toBe("sha256:ab12");
    expect(fingerprintShort(null)).toBe("");
    expect(fingerprintShort(undefined)).toBe("");
  });
});

describe("trustBanner", () => {
  function trust(overrides: Partial<PluginTrustInfo> = {}): PluginTrustInfo {
    return {
      level: "untrusted",
      warning: "unsigned warning",
      keyId: null,
      publisher: null,
      publicKey: null,
      requiresAcceptance: true,
      isBlocked: false,
      ...overrides,
    };
  }

  it("maps verified to a success banner naming the publisher and fingerprint", () => {
    const b = trustBanner(
      trust({
        level: "verified",
        warning: "",
        publisher: "ACME",
        keyId: "sha256:ab12cd34ef56ab129f0e",
      })
    );
    expect(b.tone).toBe("success");
    expect(b.title).toBe("Verified publisher");
    expect(b.description).toContain("ACME");
    expect(b.description).toContain("sha256:ab12…");
  });

  it("maps signed to a warning banner with the fingerprint", () => {
    const b = trustBanner(
      trust({ level: "signed", warning: "", keyId: "sha256:77de11aa22bb1a3c" })
    );
    expect(b.tone).toBe("warning");
    expect(b.title).toBe("Signed — new publisher");
  });

  it("maps untrusted to a warning banner and tampered to a danger banner", () => {
    expect(trustBanner(trust({ level: "untrusted" })).tone).toBe("warning");
    const t = trustBanner(trust({ level: "tampered", warning: "blocked", isBlocked: true }));
    expect(t.tone).toBe("danger");
    expect(t.title).toBe("Signature invalid");
  });
});

describe("describeFilesystemPath (#4533)", () => {
  const resolved = [
    { declared: "${home}/.kube", resolved: "/Users/alice/.kube" },
    { declared: "${config}/k8s", resolved: null },
  ];

  it("shows a placeholder entry with the folder it resolves to", () => {
    expect(describeFilesystemPath("${home}/.kube", resolved)).toBe(
      "${home}/.kube → /Users/alice/.kube"
    );
  });

  it("says when a placeholder cannot be resolved on this computer", () => {
    expect(describeFilesystemPath("${config}/k8s", resolved)).toBe(
      "${config}/k8s (not available on this computer)"
    );
  });

  it("shows a plain absolute entry verbatim", () => {
    expect(describeFilesystemPath("/var/log/app", resolved)).toBe("/var/log/app");
    expect(describeFilesystemPath("/var/log/app", undefined)).toBe("/var/log/app");
  });
});

describe("plugin row labels (#5931)", () => {
  it("labels the dot with the word for its colour", () => {
    expect(pluginDotLabel("active")).toBe("On");
    expect(pluginDotLabel("disabled")).toBe("Off");
    expect(pluginDotLabel("installed")).toBe("Off");
    expect(pluginDotLabel("error")).toBe("Error");
    expect(pluginDotLabel("incompatible")).toBe("Error");
  });

  it("names the type icon in sentence case", () => {
    expect(pluginTypeName({ protocolParser: { name: "x" } } as PluginExtensions)).toBe(
      "Protocol parser"
    );
    expect(
      pluginTypeName({
        terminalBackend: { connectionType: "k", displayName: "K", configSchema: {} },
      } as PluginExtensions)
    ).toBe("Terminal backend");
    expect(pluginTypeName({})).toBe("Plugin");
  });

  it("does not use the settings (sliders) icon for a protocol parser", () => {
    const parser = { protocolParser: { name: "x" } } as PluginExtensions;
    expect(pluginTypeIcon(parser)).toBe(Binary);
    expect(pluginTypeIcon(parser)).not.toBe(SlidersHorizontal);
    expect(extensionPoints(parser)[0].icon).toBe(Binary);
    expect(
      pluginTypeIcon({
        terminalBackend: { connectionType: "k", displayName: "K", configSchema: {} },
      } as PluginExtensions)
    ).toBe(Network);
    expect(pluginTypeIcon({})).toBe(Puzzle);
  });
});

describe("pluginsIndicatorCopy (#5931)", () => {
  it("reads 'N plugin(s)' in words, not 'N · M'", () => {
    expect(pluginsIndicatorCopy(1, 1).text).toBe("1 plugin");
    expect(pluginsIndicatorCopy(3, 2).text).toBe("3 plugins");
    expect(pluginsIndicatorCopy(3, 2).text).not.toContain("·");
  });

  it("puts the enabled count and the click target in the label, which starts with the text", () => {
    const copy = pluginsIndicatorCopy(3, 2);
    expect(copy.label).toBe("3 plugins installed, 2 on — click to open the plugin list");
    expect(copy.label.startsWith(copy.text)).toBe(true);
    expect(pluginsIndicatorCopy(1, 0).label).toBe(
      "1 plugin installed, 0 on — click to open the plugin list"
    );
  });

  it("has no tone while nothing needs a look", () => {
    expect(pluginsIndicatorCopy(3, 2).tone).toBeNull();
  });

  // #9843: a failed, crashed or blocked plugin is said on the chip, as the Agents chip says one.
  it("says failed, crashed and blocked plugins, red for a failure or crash", () => {
    const copy = pluginsIndicatorCopy(5, 1, 0, { failed: 1, crashed: 1, blocked: 2 });
    expect(copy.text).toBe("5 plugins · 1 failed · 1 crashed · 2 blocked");
    expect(copy.label).toBe(
      "5 plugins · 1 failed · 1 crashed · 2 blocked, 1 on — click to show the first that needs a look"
    );
    expect(copy.label.startsWith(copy.text)).toBe(true);
    expect(copy.tone).toBe("error");
    expect(pluginsIndicatorCopy(2, 0, 0, { crashed: 1 }).tone).toBe("error");
  });

  it("is amber for a blocked plugin or an update, with the update said last", () => {
    expect(pluginsIndicatorCopy(3, 2, 0, { blocked: 1 }).tone).toBe("notice");
    const copy = pluginsIndicatorCopy(3, 2, 1, { blocked: 1 });
    expect(copy.text).toBe("3 plugins · 1 blocked · 1 update");
    expect(copy.label).toBe(
      "3 plugins · 1 blocked · 1 update available, 2 on — click to show the first that needs a look"
    );
    expect(copy.tone).toBe("notice");
  });

  it("keeps the update-only wording, now with the amber tone", () => {
    const copy = pluginsIndicatorCopy(3, 2, 1);
    expect(copy.text).toBe("3 plugins · 1 update");
    expect(copy.label).toBe(
      "3 plugins · 1 update available, 2 on — click to show the first that needs a look"
    );
    expect(copy.tone).toBe("notice");
  });
});

describe("plugins waiting for a switch or trust (#6922)", () => {
  const backend = {
    terminalBackend: { connectionType: "kube-exec", displayName: "Kube", configSchema: {} },
  } as PluginExtensions;
  const parser = {
    protocolParser: { name: "hex", entryPoint: "parser.js" },
  } as PluginExtensions;
  const widget = {
    statusBarWidget: { position: "right", entryPoint: "widget.js" },
  } as PluginExtensions;
  const theme = {
    theme: { themes: [{ id: "a", name: "A", file: "themes/a.json" }] },
  } as PluginExtensions;

  function installed(
    extensions: PluginExtensions,
    state: InstalledPlugin["state"],
    errorMessage?: string
  ) {
    return { manifest: manifest({ name: "Kube", extensions }), state, errorMessage };
  }

  // The host's refusals, verbatim (crates/core/src/plugin/host.rs HostError).
  const DISABLED =
    "native plugins are disabled; enable native plugins and trust this plugin to load it";
  const UNTRUSTED =
    "native plugin `kube-exec` is not trusted for its current library and access; review and trust it to load";

  it("reads a native plugin refused because native plugins are off as waiting", () => {
    expect(DISABLED.startsWith(NATIVE_PLUGINS_DISABLED_ERROR)).toBe(true);
    const plugin = installed(backend, "error", DISABLED);
    expect(pluginGateWait(plugin, false)).toBe("nativeOff");
    expect(pluginGateWait(plugin, true)).toBe("nativeOff");
    expect(pluginDisplayState(plugin, false)).toBe("waiting");
  });

  it("reads a native plugin refused because it is not trusted as waiting", () => {
    expect(pluginGateWait(installed(backend, "error", UNTRUSTED), false)).toBe("nativeUntrusted");
  });

  it("keeps a real native load failure an error", () => {
    const plugin = installed(backend, "error", "plugin panicked during `create`");
    expect(pluginGateWait(plugin, false)).toBeNull();
    expect(pluginDisplayState(plugin, false)).toBe("error");
    expect(pluginGateWait(installed(backend, "error"), false)).toBeNull();
  });

  it("only treats the gate text as waiting for a native plugin in error", () => {
    expect(pluginGateWait(installed(parser, "error", DISABLED), false)).toBeNull();
    expect(pluginGateWait(installed(backend, "disabled", DISABLED), false)).toBeNull();
    expect(pluginGateWait(installed(backend, "active"), false)).toBeNull();
  });

  it("reads an active JavaScript plugin as waiting while frontend plugins are off", () => {
    expect(pluginGateWait(installed(parser, "active"), false)).toBe("frontendOff");
    expect(pluginGateWait(installed(widget, "active"), false)).toBe("frontendOff");
    expect(pluginDisplayState(installed(parser, "active"), false)).toBe("waiting");
    // Switched on: it runs.
    expect(pluginGateWait(installed(parser, "active"), true)).toBeNull();
    expect(pluginDisplayState(installed(parser, "active"), true)).toBe("active");
    // A disabled one is just disabled; a theme needs no JavaScript.
    expect(pluginGateWait(installed(parser, "disabled"), false)).toBeNull();
    expect(pluginGateWait(installed(theme, "active"), false)).toBeNull();
  });

  it("shows waiting as 'Blocked', not a red Error or green Enabled (#8200)", () => {
    expect(pluginDotState("waiting")).toBe("waiting");
    expect(pluginStatusLabel("waiting")).toBe("Blocked");
    expect(pluginDotLabel("waiting")).toBe("Blocked");
    expect(pluginRowMarker("waiting")).toBe("Blocked");
  });

  it("names the next step in the reason and the button", () => {
    const off = pluginGateWaitCopy("nativeOff", "Kubernetes Exec");
    expect(off.reason).toBe(
      "Blocked · Native plugins are switched off. Turn them on and trust Kubernetes Exec in Settings ▸ Plugins."
    );
    expect(off.action).toBe("Open native plugin settings");
    const untrusted = pluginGateWaitCopy("nativeUntrusted", "Kubernetes Exec");
    expect(untrusted.reason).toContain("Kubernetes Exec is not trusted yet");
    expect(untrusted.action).toBe("Review and trust Kubernetes Exec");
    const frontend = pluginGateWaitCopy("frontendOff", "Hex");
    expect(frontend.reason).toContain("Frontend (JavaScript) plugins are switched off");
    expect(frontend.action).toBe("Open frontend plugin settings");
  });

  it("tells the install dialog what else a plugin needs before it runs", () => {
    expect(pluginInstallGateNote(backend, false)).toContain("turn on native plugins and trust");
    expect(pluginInstallGateNote(backend, true)).toContain("turn on native plugins and trust");
    expect(pluginInstallGateNote(parser, false)).toContain("turn on frontend (JavaScript) plugins");
    expect(pluginInstallGateNote(parser, true)).toBeNull();
    expect(pluginInstallGateNote(theme, false)).toBeNull();
  });
});

describe("pluginsShortCount (#9915)", () => {
  it("keeps the leading number when nothing needs a look", () => {
    expect(pluginsShortCount(0, {})).toBeUndefined();
  });

  it("shows the failed and crashed plugins beside the red mark", () => {
    // "2 plugins · 1 crashed" shrinks to 1, never 2.
    expect(pluginsIndicatorCopy(2, 2, 0, { crashed: 1 }).text).toBe("2 plugins · 1 crashed");
    expect(pluginsShortCount(0, { crashed: 1 })).toBe(1);
    expect(pluginsShortCount(1, { failed: 1, crashed: 1, blocked: 2 })).toBe(2);
  });

  it("shows the blocked plugins and updates beside the amber mark", () => {
    expect(pluginsShortCount(1, {})).toBe(1);
    expect(pluginsShortCount(1, { blocked: 2 })).toBe(3);
  });

  it("shows every plugin when all of them failed", () => {
    expect(pluginsShortCount(0, { failed: 3 })).toBe(3);
  });
});
