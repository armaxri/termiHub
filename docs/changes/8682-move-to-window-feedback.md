### Fixed

- Multiple windows: after **Move to window**, the window the tab went to now comes to the front
  with the moved tab shown. A failed move keeps the tab and shows a message with Retry, and a
  move to a window that has just closed is refused instead of leaving the session running
  without a tab. Moving the last tab out of an extra window closes it, by menu as by dragging.
  **Focus window** in the tab menu now reports a failure the way Open Connections does (#8682).
