### Added

- Docker: connections now have **Initial command** and **Command marks (shell hook)** under
  Docker options, like local shell, WSL and SSH (#9504). The initial command runs once the
  container's shell waits at its prompt, in new, existing and Compose containers. With the
  hook on, termiHub types it into bash or zsh once the prompt is up and keeps it off the
  screen.

<!-- system-test-gap: #9521 needs a running container; covered by unit tests of the exec output tap, the hook line in real shells and the prompt probe -->

### Changed

- The **Command marks (shell hook)** help is shorter and reads the same for every shell
  type: what you get, how the hook gets into the shell and what stays there, plus a type's
  own note (PowerShell, Windows SSH hosts). The upgrade-history sentence is gone.
