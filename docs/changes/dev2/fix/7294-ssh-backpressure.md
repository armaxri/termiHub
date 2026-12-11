### Fixed

- SSH: a large paste into a program that echoes it (`cat > file`, a heredoc, an
  editor) no longer hangs the session for good, and behind a jump host it no
  longer freezes the other sessions on the same gateway (#7294).
- Agents: a large paste into an agent session no longer hangs every tab, file
  browser and monitor on that agent (#7294).
- SSH: many SSH tabs whose output is paused at once (a broadcast `cat` of a big
  file) no longer stall the whole app (#7294).
- SSH: input to a host that takes it slower than it is pasted waits for the host
  instead of queueing without limit; after 30 seconds without progress the write
  fails with a timeout error instead of being dropped silently (#7294).
