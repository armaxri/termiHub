### Changed

- Status bar: chips that look alike now behave alike (#8716). A click on a status-bar chip never
  changes anything by itself. **Highlighting** opens a menu with **On** and **Off for this
  session** (the current one ticked) and **Highlighting settings…**, and reads "Highlighting: On"
  or "Highlighting: Off". **Broadcast** opens a menu that lists the target terminals, connected
  or not, with **Stop broadcast**. **Interface size** opens a menu of sizes with the current one
  ticked, **Zoom in**, **Zoom out** and **Reset to 100 %**, each with its shortcut. The SSH,
  serial, workspace and host-stats chips open their menus the same way.
- Status bar: every tooltip uses the app's own tooltip (#8716), so they all look the same and
  open after the same delay. The SSH chip's tooltip ends with what its shield means.
