### Fixed

- SSH into Git Bash or MSYS2 on a Windows OpenSSH host: after the terminal is
  resized, termiHub now sends the host the same harmless Shift key-up it sends
  local MSYS shells, so the host's console swallows that instead of the first
  key you type. Only Windows OpenSSH hosts get it; no other host receives any
  extra bytes (#6364).
