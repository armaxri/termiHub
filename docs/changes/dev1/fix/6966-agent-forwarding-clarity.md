### Changed

- SSH: the **Forward SSH agent** toggle states its risk: anyone with admin rights on the host can
  use your keys while you're connected (#6966).
- SSH: the SSH chip's tooltip says "Agent forwarded" while agent forwarding is on for the
  session (#6966).

### Fixed

- SSH: a session with agent forwarding on, on a computer with no SSH agent running, says so in a
  strip above the terminal with **Set up SSH agent**, instead of skipping forwarding silently and
  leaving onward `ssh` on the host to fail with "Permission denied (publickey)" (#6966).
