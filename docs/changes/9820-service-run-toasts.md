### Changed

- Starting, stopping or restarting a tunnel no longer shows a "Starting…", "Stopping…" or
  "Restarting…" toast over its own row: the row shows it, as it already did for file servers.
  When the service's row or tab isn't on screen (a start from the command palette with Services
  closed, a tunnel that starts with its connection), one toast tells how it ended, for tunnels
  and file servers alike. A failure still always tells you (#9820).
