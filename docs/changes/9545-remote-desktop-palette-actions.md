### Added

- Remote desktop: the toolbar's actions are now commands. **Send
  Ctrl+Alt+Del**, **Send Windows key**, **Remote desktop clipboard**, **Remote
  desktop files**, **Scaling: Fit to tab / 1:1 pixel / Match window**, **Full
  screen** and **Disconnect remote desktop** are listed in the command palette
  while a connected remote desktop tab is active. They can be given a key in
  Settings → Keyboard → Remote desktop. They ship without one, so every key
  still reaches the remote machine. A key you bind works while the desktop
  holds the keyboard too, and is not sent to the remote (#9545).

<!-- system-test-gap: #9577 palette listing and a bound key in the captured canvas need a mock-backend system test; covered by vitest for now -->
