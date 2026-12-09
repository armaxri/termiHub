### Changed

- Reconnecting after you typed `exit` or chose **Disconnect** now marks the
  scrollback "— new session hh:mm:ss —" instead of claiming running programs
  were lost; a dropped connection still says so (#7077).
- A local, WSL or Docker shell's tab menu offers **End session** instead of
  **Disconnect**. Its scrollback reads "— ended by you hh:mm:ss —" and the
  notice "You ended this session.", with **Restart** to start it again (#7077).
