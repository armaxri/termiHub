### Added

- Connection tabs without a terminal (FTP, FTPS) now have **Disconnect** in the tab menu and the
  maximized view's title menu while connected, and **Reconnect** once you disconnected or the
  connect failed. These are the same items a terminal or remote desktop tab has (#9550).
  Disconnecting keeps the tab open on a "Session ended" screen with **Reconnect**.
- Closing a connected FTP tab now asks first, under the same "confirm before closing a live
  session" setting as a terminal. The dialog says that closing disconnects the file browser from
  the server. Closing several tabs, closing a window and quitting now list a connected FTP tab
  too, and the tab shows the same connecting, failed and ended marks as other tabs.

<!-- system-test-gap: #9574 file-browser tab menus and close confirms need a system test against an FTP fixture; covered by vitest for now -->
