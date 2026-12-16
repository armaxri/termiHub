### Security

- SSH X11 forwarding: when the server refuses X11 forwarding (`X11Forwarding no`,
  the OpenSSH default), termiHub no longer forwards X11 anyway. The session runs
  without X11 and says so in the terminal and in Open connections. The old
  fallback (a display port on the server's localhost) is now the per-connection
  **X11 fallback when the server refuses** option, off by default, with a warning
  that other users on the server can reach that port. Even when turned on, it
  only lets through programs that present the session's one-off cookie, and it
  never types your real X11 cookie into the remote shell (#7752).
