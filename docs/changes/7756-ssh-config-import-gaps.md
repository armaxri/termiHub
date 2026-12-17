### Fixed

- Import from `~/.ssh/config` no longer drops settings silently (#7756). Each host in the
  preview lists the settings termiHub cannot take over: a `ProxyCommand` (the imported
  connection goes directly to the host), a `HostKeyAlias`, `UserKnownHostsFile` or
  `GlobalKnownHostsFile` (the host key may need to be trusted again), and any `IdentityFile`
  after the first. Settings of a jump host are listed too. Hosts with a `ProxyCommand` start
  unselected in the bulk import.
