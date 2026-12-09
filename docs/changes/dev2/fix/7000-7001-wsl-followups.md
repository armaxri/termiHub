### Fixed

- WSL: a starting directory that does not exist inside the distribution no longer fails the launch.
  The shell starts in home, says so in the terminal, and shows the same "Starting directory not
  found" strip with **Edit connection** as a local shell (#7000).
- Local shell: after the guided Git Bash setup, a just-installed Git Bash now appears in the Shell
  picker without restarting the app (#7001).
