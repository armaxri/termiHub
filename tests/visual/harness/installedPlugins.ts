/**
 * The `installedPlugins` scenario of the rendered visual checks (#6513):
 * `list_plugins` answers with one plugin of each shape the plugin detail tab
 * renders differently — an active native terminal backend with folders and a
 * connection policy, one the host disabled after crashes, one whose
 * manifest no longer validates, a just-installed native plugin that waits for
 * the native switch, and a JavaScript plugin while frontend plugins are off
 * (#6922).
 */
import type { NativePluginTrust } from "../../../app/src/types/plugin";

/** The plugin ids, so the spec can open each one's detail tab. */
export const INSTALLED_PLUGIN_IDS = {
  active: "kube-exec",
  disabled: "syslog-highlighter",
  invalid: "old-serial-tools",
  nativeWaiting: "docker-exec",
  frontendWaiting: "hex-inspector",
} as const;

const INSTALLED_AT = Date.parse("2026-10-01T12:00:00Z");

/**
 * `get_native_plugin_trust`, as the backend answers on a fresh install
 * (#8452): native plugins off, nothing trusted, and its disclosure text.
 */
export const NATIVE_PLUGIN_TRUST: NativePluginTrust = {
  enabled: false,
  disclosure:
    "Native plugins run in a separate, sandboxed process. A plugin can only use its own data " +
    "folder and the access listed below; termiHub checks every network or file request it " +
    "makes. Only trust plugins from sources you trust: a plugin still controls what appears in " +
    "its terminal.",
  acknowledged: [],
};

/** `get_plugin_host_platform`: this computer's target triple. */
export const HOST_PLATFORM = "x86_64-unknown-linux-gnu";

/** `list_plugins`. */
export const INSTALLED_PLUGINS = [
  {
    manifest: {
      id: INSTALLED_PLUGIN_IDS.active,
      name: "Kubernetes Exec",
      version: "1.4.2",
      author: "k8s-contrib",
      description: "Open shells in Kubernetes pods, picked by context, namespace and pod.",
      license: "MIT",
      apiVersion: "1.1",
      platforms: ["linux", "macos", "windows"],
      permissions: ["terminal", "network", "filesystem"],
      filesystemPaths: ["${home}/.kube", "/var/log/kube-exec-with-a-long-folder-name/"],
      connectionPolicy: { maxConnections: 16, allowLocalNetwork: true },
      extensions: {
        terminalBackend: {
          connectionType: "kube-exec",
          displayName: "Kubernetes Exec",
          configSchema: {},
          // Multi-platform, so the tab lists every shipped platform.
          libraries: {
            "x86_64-unknown-linux-gnu": "backend/x86_64-unknown-linux-gnu/libkube_exec.so",
            "aarch64-apple-darwin": "backend/aarch64-apple-darwin/libkube_exec.dylib",
            "x86_64-pc-windows-msvc": "backend/x86_64-pc-windows-msvc/kube_exec.dll",
          },
        },
      },
      updateUrl: "https://plugins.example.com/kube-exec/update.json",
    },
    state: "active",
    resolvedFilesystemPaths: [{ declared: "${home}/.kube", resolved: "/home/visual/.kube" }],
    installedAt: INSTALLED_AT,
  },
  {
    manifest: {
      id: INSTALLED_PLUGIN_IDS.disabled,
      name: "Syslog Highlighter",
      version: "0.3.0",
      author: "ops-tools",
      description: "Colours syslog severities in terminal output.",
      license: "Apache-2.0",
      apiVersion: "1.0",
      platforms: ["linux", "macos", "windows"],
      permissions: ["terminal"],
      extensions: {
        protocolParser: {
          name: "syslog",
          description: "Highlights syslog severities",
          entryPoint: "parser.js",
        },
      },
    },
    state: "disabled",
    errorMessage: "Switched off after 3 crashes",
    installedAt: INSTALLED_AT,
  },
  {
    // Listed under a placeholder manifest (#4392): only name and version read.
    manifest: {
      id: INSTALLED_PLUGIN_IDS.invalid,
      name: "Old Serial Tools",
      version: "0.9.1",
      author: "",
      description: "",
      license: "",
      apiVersion: "",
      platforms: [],
      permissions: [],
      extensions: {},
    },
    state: "error",
    errorMessage: 'manifest.json: unknown permission "serial-raw"',
    invalidManifest: true,
    installedAt: INSTALLED_AT,
  },
  {
    // Just installed, with "Enable native plugins" still off (the default):
    // the host refuses the load with this text (#6922).
    manifest: {
      id: INSTALLED_PLUGIN_IDS.nativeWaiting,
      name: "Docker Exec",
      version: "0.2.0",
      author: "container-tools",
      description: "Open shells in running Docker containers.",
      license: "MIT",
      apiVersion: "1.1",
      platforms: ["linux"],
      permissions: ["terminal"],
      extensions: {
        terminalBackend: {
          connectionType: "docker-exec",
          displayName: "Docker Exec",
          configSchema: {},
          libraries: {
            "x86_64-unknown-linux-gnu": "backend/x86_64-unknown-linux-gnu/libdocker_exec.so",
          },
        },
      },
    },
    state: "error",
    errorMessage:
      "native plugins are disabled; enable native plugins and trust this plugin to load it",
    installedAt: INSTALLED_AT,
  },
  {
    // Switched on, while "Enable frontend (JavaScript) plugins" is off (#6922).
    manifest: {
      id: INSTALLED_PLUGIN_IDS.frontendWaiting,
      name: "Hex Inspector",
      version: "1.0.0",
      author: "byte-tools",
      description: "Shows terminal output as hex for binary protocols.",
      license: "MIT",
      apiVersion: "1.0",
      platforms: ["linux", "macos", "windows"],
      permissions: ["terminal"],
      extensions: {
        protocolParser: {
          name: "hex",
          description: "Hex dump of terminal output",
          entryPoint: "parser.js",
        },
      },
    },
    state: "active",
    installedAt: INSTALLED_AT,
  },
];
