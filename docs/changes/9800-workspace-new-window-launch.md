### Fixed

- Opening a workspace in a new window now opens it the same way as Launch: locked saved
  passwords are unlocked once, up front; remote agents with saved credentials connect first,
  so their tabs open live instead of as agent errors; the row and status bar show
  "Launching"; and a second launch waits its turn (#9800).
- Canceling the unlock during a workspace launch now says the launch was canceled instead
  of doing nothing visible (#9800).
