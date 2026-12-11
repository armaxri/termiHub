### Fixed

- Tunnels: a forwarded connection whose local program stops reading (a `psql`
  pager left open, a paused download through a SOCKS tunnel) no longer freezes
  the SSH connection, its other tunnels and terminals, or, behind a jump host,
  every session on the gateway. A connection that falls more than 8 MiB behind is
  closed on its own (#7297). X11 and agent forwarding are covered the same way.
- SSH: a tab behind a jump host whose output is paused no longer stalls the other
  sessions and tunnels on the same gateway (#7330).
- Tunnels: a failed accept (a port probe that resets before it is accepted, or
  the app at its open-file limit) no longer takes a local or SOCKS tunnel down; it
  retries (#7297).
- Tunnels: stopping a tunnel now also closes the connections it is relaying,
  instead of leaving them open over a session the app no longer shows (#7297).
