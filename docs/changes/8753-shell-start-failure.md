### Fixed

- Terminal: a local, WSL or Docker shell that exits right after it starts
  because its program is missing or cannot run (exit code 126 or 127) now
  reads "Couldn't start the shell" and names the program, for example a Docker
  Shell the image lacks. **Edit connection** leads and opens the editor on the
  Shell setting; **Restart** stays as a secondary action. Before, the strip read
  "Process exited (code 127)" with only a Restart that failed the same way
  (#8753).
