### Fixed

- WSL: a saved connection whose distribution was removed or renamed now fails with "WSL
  distribution not found". The screen names the distribution, shows the `wsl --install -d` command,
  and **Edit connection** opens the Distribution field. It no longer shows `wsl.exe`'s raw error
  and "Process exited" (#6991).
- WSL: with no distribution installed, the connection form says so and shows `wsl --install`, with a
  **Refresh** button, instead of an empty, locked Distribution field (#6991).
- Connection forms and Settings ▸ Default shell: a saved choice that is no longer available, such
  as a removed distribution or an uninstalled shell, now shows as "<value> (not found)". The field
  stays editable and asks for another choice. It no longer looks blank or saves silently (#6991).
- The WSL form no longer shows the `${VAR}` hint, since none of its fields expands variables
  (#6991).
