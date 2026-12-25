### Fixed

- Multiple windows can now be told apart. The second window is "Window 2" (not "Window 1"),
  and a new window reuses the lowest free number, so two open windows read "Main window" and
  "Window 2". Every surface names the main window the same way. With more than one window open,
  the window title (macOS included) shows the window's name after the active tab, so the macOS
  Window menu, Mission Control, Alt+Tab and the taskbar match the pickers. **Move to window** and
  the close dialog's **Move to** list show each window's active tab and tab count, like
  **Move to panel**. On macOS, the File menu has **New Window** (#8681).
