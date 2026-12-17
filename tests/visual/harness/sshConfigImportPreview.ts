/**
 * The `sshConfigImport` scenario of the rendered visual checks (#7820):
 * `~/.ssh/config` lists direct hosts, a host behind a `ProxyJump`, and two
 * `ProxyCommand` hosts with the warnings the import shows for them, so the
 * bulk preview renders the held-back line and per-row warnings. All data is
 * synthetic.
 */

const PROXY_WARNING = (cmd: string) => ({
  directive: "ProxyCommand",
  message: `ProxyCommand isn't supported (${cmd}). Imported, this host connects directly, not through that command.`,
});

/** `import_ssh_config_connections`: every concrete `Host` alias. */
export const SSH_CONFIG_CONNECTIONS = [
  {
    name: "web",
    host: "web.example.test",
    port: 22,
    username: "deploy",
    authMethod: "agent",
    proxyJump: [],
  },
  {
    name: "db",
    host: "db.internal.example.test",
    port: 22,
    username: "deploy",
    authMethod: "key",
    keyPath: "/home/visual/.ssh/id_ed25519",
    proxyJump: [{ host: "bastion.example.test", port: 22, username: "jump", authMethod: "agent" }],
  },
  {
    name: "ssm-worker",
    host: "i-0abc123def4567890",
    port: 22,
    username: "ec2-user",
    authMethod: "agent",
    proxyJump: [],
    proxyCommand: "aws ssm start-session --target %h",
    warnings: [PROXY_WARNING("aws ssm start-session --target %h")],
  },
  {
    name: "legacy",
    host: "legacy.example.test",
    port: 2222,
    username: "admin",
    authMethod: "key",
    keyPath: "/home/visual/.ssh/id_legacy",
    proxyJump: [],
    proxyCommand: "nc -X 5 -x proxy.example.test:1080 %h %p",
    warnings: [
      PROXY_WARNING("nc -X 5 -x proxy.example.test:1080 %h %p"),
      {
        directive: "HostKeyAlias",
        message:
          "HostKeyAlias legacy-key isn't used. termiHub looks up the host key under the host name, so you may be asked to trust it again.",
      },
    ],
  },
];
