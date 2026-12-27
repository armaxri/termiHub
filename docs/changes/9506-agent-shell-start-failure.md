### Fixed

- Terminal: a local, WSL or Docker shell on a remote agent that exits right
  after it starts now reads "Couldn't start the shell" and names the program
  or distribution, the same as a shell on this computer. **Edit connection**
  leads and opens the agent's saved connection on its Shell setting;
  **Restart** stays as a secondary action. Before, the strip read "Process
  exited (code 127)" with a Reconnect that failed the same way every time. If
  the agent link itself dropped, the strip still offers Reconnect (#9506).
