### Fixed

- RDP/VNC **Clipboard sync** now reaches this computer's clipboard both ways: text copied on the
  remote desktop can be pasted here right away, and text copied here is sent to the remote when
  you click into the desktop, so Ctrl+V on the remote pastes it (#6927).
- **Send to remote** in the clipboard panel says "Clipboard sent to remote" only once the remote
  has it; otherwise it shows why it was not sent, for example when another window controls the
  session (#6927).
- View-only sessions no longer offer **Send to remote** (#6927).
