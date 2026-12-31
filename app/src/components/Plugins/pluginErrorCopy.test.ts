import { describe, expect, it } from "vitest";

import { pluginErrorCopy, type PluginErrorKind } from "./pluginErrorCopy";

/** A failed plugin named "Docker Exec" whose host said `errorMessage`. */
function failed(errorMessage: string | undefined, extra: { invalidManifest?: boolean } = {}) {
  return {
    manifest: { name: "Docker Exec" },
    state: "error" as const,
    errorMessage,
    ...extra,
  };
}

describe("pluginErrorCopy (#9976)", () => {
  // One real host message per mapped kind, as `HostError` and the manifest
  // checks word them (crates/core/src/plugin/{host,manifest,manager}.rs).
  const cases: [string, string, PluginErrorKind][] = [
    [
      "unknown permission in a manifest",
      'manifest.json: unknown permission "serial-raw"',
      "invalidManifest",
    ],
    [
      "a manifest that does not parse",
      "invalid plugin manifest: unknown variant `serial-raw`, expected one of `terminal` at line 9",
      "invalidManifest",
    ],
    [
      "a manifest field that fails validation",
      "plugin manifest `filesystemPaths` entry `etc` is invalid: it is not absolute",
      "invalidManifest",
    ],
    [
      "another platform",
      "plugin is not available for this platform (aarch64-apple-darwin); it ships native libraries for: x86_64-unknown-linux-gnu",
      "wrongPlatform",
    ],
    [
      "a library that changed after install",
      "backend library `/p/lib.so` failed its pre-load integrity check",
      "filesChanged",
    ],
    [
      "an install record that no longer matches",
      "native plugin `docker-exec` does not match its install record: hash differs",
      "filesChanged",
    ],
    [
      "a signature that no longer verifies",
      "plugin signature re-verification failed before load: bad signature",
      "filesChanged",
    ],
    ["a missing library", "no backend library found at `/p/lib.so`", "missingFiles"],
    [
      "an untrusted publisher key",
      "native plugin `docker-exec` is signed by a publisher key that is not trusted: ab12",
      "untrustedPublisher",
    ],
    [
      "an ABI mismatch",
      "plugin manifest declares apiVersion `1.0` but its backend library was built for ABI 2.0; repackage the plugin so the two match",
      "builtForOtherVersion",
    ],
    [
      "a missing symbol",
      "plugin library is missing the required symbol `termihub_plugin_init`",
      "builtForOtherVersion",
    ],
    [
      "a library that does not open",
      "failed to open plugin library `/p/lib.so`: image not found",
      "builtForOtherVersion",
    ],
    ["a failed initialization", "plugin initialization failed: config missing", "startupFailed"],
    ["a panic", "plugin panicked during `init`", "startupFailed"],
    [
      "a runner that does not start",
      "plugin runner `/app/termihub-plugin-runner` could not be started: No such file",
      "runnerUnavailable",
    ],
    [
      "a permission mismatch",
      "plugin permission check failed: provides a terminal backend without the terminal permission",
      "accessMismatch",
    ],
  ];

  it.each(cases)("maps %s to a plain lead, a next step and the raw text", (_, raw, kind) => {
    const copy = pluginErrorCopy(failed(raw))!;
    expect(copy.kind).toBe(kind);
    // The lead and the next step say it in plain words, never the raw text.
    expect(copy.lead).not.toContain(raw);
    expect(copy.lead).not.toMatch(/manifest|ABI|symbol|`/i);
    expect(copy.nextStep).not.toMatch(/manifest|ABI|symbol|`/i);
    expect(copy.lead.endsWith(".")).toBe(true);
    expect(copy.nextStep.endsWith(".")).toBe(true);
    // The raw text stays, for plugin authors.
    expect(copy.details).toBe(raw);
  });

  it("names the plugin in the lead", () => {
    expect(pluginErrorCopy(failed("plugin panicked during `init`"))!.lead).toContain("Docker Exec");
  });

  it("reads a manifest the host flagged invalid as invalid, whatever its text", () => {
    const copy = pluginErrorCopy(
      failed("could not read plugin manifest: denied", { invalidManifest: true })
    )!;
    expect(copy.kind).toBe("invalidManifest");
    expect(copy.nextStep).toBe("Uninstall it or install a fixed version.");
  });

  it("falls back to a plain generic lead plus the raw text for an unknown failure", () => {
    const copy = pluginErrorCopy(failed("dependency aws CLI not found in PATH"))!;
    expect(copy.kind).toBe("unknown");
    expect(copy.lead).toBe("Docker Exec failed to start.");
    expect(copy.details).toBe("dependency aws CLI not found in PATH");
  });

  it("says a failure without a message plainly, with no details", () => {
    const copy = pluginErrorCopy(failed("   "))!;
    expect(copy.lead).toBe("Docker Exec failed to start.");
    expect(copy.details).toBeUndefined();
  });

  it("says an incompatible plugin does not work with this termiHub", () => {
    const copy = pluginErrorCopy({
      manifest: { name: "Old Plugin" },
      state: "incompatible",
      errorMessage: undefined,
    })!;
    expect(copy.kind).toBe("incompatible");
    expect(copy.lead).toBe("Old Plugin does not work with this version of termiHub.");
    expect(copy.details).toBeUndefined();
  });

  it("has nothing to say for a plugin that did not fail", () => {
    expect(
      pluginErrorCopy({ manifest: { name: "K" }, state: "active", errorMessage: undefined })
    ).toBeNull();
    expect(
      pluginErrorCopy({
        manifest: { name: "K" },
        state: "disabled",
        errorMessage: "Disabled after 3 crashes",
      })
    ).toBeNull();
  });
});
