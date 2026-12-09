### Fixed

- Local shells on macOS: when termiHub was started from Finder, the Dock or
  Spotlight, Fish, Nushell and PowerShell installed with Homebrew or Nix
  failed with "Couldn't start the shell". termiHub now starts each shell from
  the path shown next to it in the Shell list (#6990).
- A login shell outside `/bin` (for example `/opt/homebrew/bin/fish` or
  Homebrew bash 5) is now the default terminal as chosen, instead of failing
  or silently starting the system bash 3.2. A default shell that is not in the
  list gets its own entry, labelled with its path (#6990).
- The Session Picker's Docker and Podman sections now appear when termiHub
  runs from Finder: the `docker` and `podman` programs are found in the
  Homebrew, Nix, Docker Desktop and Podman install directories (#6990).
