### Fixed

- macOS: closing a second window (for example after moving its tabs to another window) could
  crash the whole app inside WebKit. The window now disappears first and is destroyed a moment
  later, once its last frame has been drawn (#6368).
