### Fixed

- An SSH tab to a host that asks a one-time code no longer asks for a second
  code a moment after it connected. The status-bar monitor and the process
  table now run their commands over the tab's own connection instead of
  signing in again, for direct, jump-host and agent-hosted SSH tabs alike.
- Where the monitor cannot use the tab's connection, it never opens a sign-in
  dialog on its own: it shows "Monitoring unavailable: it needs a second login
  to this host" with Retry.
