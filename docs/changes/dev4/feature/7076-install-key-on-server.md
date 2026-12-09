### Added

- SSH keys: **Install on server…** next to **Copy public key** in the SSH
  connection editor, and in the "Generate new key…" result, installs the key
  the way `ssh-copy-id` does. It asks for the server password once (it is not
  saved), signs in through the connection's host, port, user and jump hosts,
  and adds the public key to `~/.ssh/authorized_keys`, creating `~/.ssh`
  (0700) and the file (0600) when needed. A key that is already there is not
  added again. The dialog says whether the key was installed or already
  there, or why it failed. A Windows OpenSSH server, which has no POSIX
  shell, gets **Copy public key** instead. A connection that still signs in
  with a password is offered **Switch to SSH key** (#7076).
