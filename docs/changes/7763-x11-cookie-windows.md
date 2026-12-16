### Added

- SSH: the opt-in X11 fallback now works on Windows servers (PowerShell or
  cmd.exe). termiHub writes the session's one-off X11 cookie into a file in
  your profile folder over SFTP, sets `XAUTHORITY` to it, and removes the
  file when the session ends. The cookie is never typed into the shell
  (#7763).

<!-- system-test-gap: #7763 needs a real Win32-OpenSSH host with an X server; covered by the core x11_xauth_file unit tests over the in-memory SFTP server -->
