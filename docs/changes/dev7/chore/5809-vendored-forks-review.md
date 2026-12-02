### Fixed

- RDP: a redirected drive whose name has characters outside ASCII keeps its name on Windows
  hosts instead of showing one `_` per character (#5809).
- RDP: redirections from gnome-remote-desktop and other FreeRDP-based servers are followed
  instead of ending the connection (#5809).

### Security

- Embedded FTP server: a connection that never completes its PROXY header is closed after
  5 seconds, and a control line longer than 8 KiB is refused, also behind termiHub's own relay
  (libunftp 0.25.1, #5809).
