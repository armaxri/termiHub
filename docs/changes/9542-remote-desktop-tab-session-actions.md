### Added

- Remote desktop tabs (RDP, VNC) now have **Disconnect** in the tab menu and
  the maximized view's title menu while connected, and **Reconnect** once the
  session ended or failed. These are the same items a terminal tab has (#9542).
- Closing a connected remote desktop now asks first, under the same "confirm
  before closing a live session" setting as a terminal. The dialog says that
  closing disconnects the remote desktop and that programs on the remote
  computer keep running. Closing several tabs, closing a window and quitting
  now list a connected remote desktop too.

<!-- system-test: tests/system/tests/test_remote_desktop_session_controls.py -->
