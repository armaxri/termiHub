### Changed

- The gear menu, the file editor's right-click menu and the serial rows now call
  each action what the command palette and Settings → Keyboard call it:
  "Open settings" (was "Settings"), "Open command palette…" (was "Command
  palette"), "Show keyboard shortcuts" (was "Keyboard shortcuts"), "Find in
  file", "Replace in file" and "Save file" (were "Find…", "Replace…" and "Save"
  in the menu), "Go to line…" (was "Go to line" in the palette), "Send serial
  break" (was "Send break" or "Serial: send break"), "Assert DTR" and "Assert
  RTS" (were "DTR" and "RTS" in the menus and "Serial: toggle DTR/RTS" in
  Settings → Keyboard), "Pulse DTR (reset board)" and "Echo input locally" (was
  "Local echo" or "Serial: toggle local echo"). Typing an old name in the
  palette or the Keyboard search still finds the action (#8743).
