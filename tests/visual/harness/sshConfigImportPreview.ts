/**
 * The `sshConfigImport` scenario of the rendered visual checks (#7820):
 * `~/.ssh/config` lists direct hosts, a host behind a `ProxyJump`, a host
 * whose `nc -X` ProxyCommand was translated into a SOCKS5 proxy (#7857), and
 * two `ProxyCommand` hosts termiHub can't run, with the warnings the import
 * shows for them, so the bulk preview renders the held-back line and per-row
 * warnings. All data is synthetic.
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
    // `ProxyCommand nc -X 5 -x proxy.example.test:1080 %h %p`, translated into
    // the connection's Proxy settings (#7857): selected, no ProxyCommand warning.
    proxy: { proxyType: "socks5", host: "proxy.example.test", port: 1080 },
    warnings: [
      {
        directive: "HostKeyAlias",
        message:
          "HostKeyAlias legacy-key isn't used. termiHub looks up the host key under the host name, so you may be asked to trust it again.",
      },
    ],
  },
  {
    name: "tunnel",
    host: "tunnel.example.test",
    port: 22,
    username: "ops",
    authMethod: "agent",
    proxyJump: [],
    proxyCommand: "cloudflared access ssh --hostname %h",
    warnings: [PROXY_WARNING("cloudflared access ssh --hostname %h")],
  },
];
