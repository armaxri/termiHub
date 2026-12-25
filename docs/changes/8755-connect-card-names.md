### Changed

- Terminal: the connect screen names every connection type the same way the
  connection editor does. A Podman connection's type chip says **Podman**, not
  Docker, and a serial connection's says **Serial port**. A local shell, WSL or
  a shell in a running container reads "Starting Zsh…" ("Restarting…" on a
  retry) instead of "Connecting to Zsh". Docker, WSL and local connections now
  show what they run on, as SSH, Telnet and serial connections do: the
  container, Compose service or image, the WSL distribution, or the shell
  (#8755).
