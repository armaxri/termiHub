### Fixed

- Session restore on macOS and Windows: a window that fits its screen comes back exactly where it
  was. When the window reported no title bar, the restore assumed a standard one and moved the
  window up by its height.
- Remote desktop: ⌘C, ⌘V and the other ⌘ shortcuts always reach the remote as Ctrl+key. Input
  events are now sent one after another, so a key can no longer overtake the Ctrl press before it
  and arrive as a plain letter.
