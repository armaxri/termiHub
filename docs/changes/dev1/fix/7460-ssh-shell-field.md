### Fixed

- The **Shell** field under an SSH connection's **Advanced** settings now
  takes effect. It used to be saved and then ignored, so the tab always
  started your login shell. Now the tab starts the shell you enter instead,
  like `ssh -t host zsh` (enter `zsh -l` to start it as a login shell).
  Command marks, environment variables and X11 setup still apply in bash,
  zsh and other POSIX shells, fish, PowerShell and cmd.exe. Leave the field
  empty to keep the login shell.
