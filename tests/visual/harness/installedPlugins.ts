/**
 * The `installedPlugins` scenario of the rendered visual checks (#6513):
 * `list_plugins` answers with one plugin of each shape the plugin detail tab
 * renders differently — an active native terminal backend with folders and a
 * connection policy, one the host disabled after crashes, and one whose
 * manifest no longer validates.
 */

/** The plugin ids, so the spec can open each one's detail tab. */
export const INSTALLED_PLUGIN_IDS = {
  active: "kube-exec",
  disabled: "syslog-highlighter",
  invalid: "old-serial-tools",
} as const;

const INSTALLED_AT = Date.parse("2026-10-01T12:00:00Z");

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
          // Multi-platform (PLG-011), so the tab lists every shipped platform.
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
    errorMessage: "Disabled after 3 crashes",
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
];
