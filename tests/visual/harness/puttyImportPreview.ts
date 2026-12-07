/**
 * The `puttyImport` scenario of the rendered visual checks (#6583): PuTTY has
 * saved sessions on this computer, and the preview mixes importable sessions
 * (with and without notes) with skipped ones and lists new and invalid host
 * keys, so the import dialog renders every row kind. All data is synthetic.
 */

/** `discover_putty_sessions`: the saved sessions found in the registry. */
export const PUTTY_SESSION_COUNT = 4;

/** `preview_putty_import`: one session of each row kind, plus host keys. */
export const PUTTY_PREVIEW = {
  source: "HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY",
  fromRegistry: true,
  sessions: [
    {
      key: "putty-0",
      name: "bastion",
      folderPath: [],
      sessionType: "SSH",
      target: "jump@bastion.example.com",
      connectionType: "ssh",
      settings: {
        host: "bastion.example.com",
        port: 22,
        username: "jump",
        authMethod: "key",
        keyPath: "C:\\Users\\visual\\.ssh\\jump.ppk",
      },
      notes: [],
    },
    {
      key: "putty-1",
      name: "web via socks",
      folderPath: [],
      sessionType: "SSH",
      target: "deploy@203.0.113.5",
      connectionType: "ssh",
      settings: { host: "203.0.113.5", port: 22, username: "deploy", authMethod: "password" },
      notes: [
        'The remote command "tmux attach" was not imported: termiHub opens a login shell.',
        "Port forwardings were not imported; set them up as SSH tunnels in termiHub.",
      ],
    },
    {
      key: "putty-2",
      name: "serial console",
      folderPath: [],
      sessionType: "Serial",
      target: "COM3 @ 115200",
      connectionType: "serial",
      settings: { port: "COM3", baudRate: "115200" },
      notes: [],
    },
    {
      key: "putty-3",
      name: "legacy raw",
      folderPath: [],
      sessionType: "Raw",
      target: "198.51.100.7",
      skipReason: "termiHub has no Raw connection type.",
      notes: [],
    },
  ],
  hostKeys: [
    {
      id: "ssh-ed25519@22:203.0.113.5",
      host: "203.0.113.5",
      port: 22,
      keyType: "ssh-ed25519",
      fingerprint: "SHA256:D0k/zRUCvz3ysFQzAG0q7hQl2n/TE2fiVuLyLO5vJFw",
      knownHostsLine: "203.0.113.5 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKDTD2Gcc7Keuye43",
      status: "new",
    },
    {
      id: "dss@22:198.51.100.9",
      host: "198.51.100.9",
      port: 22,
      status: "invalid",
      reason: "DSA host keys are obsolete and not supported.",
    },
  ],
};
