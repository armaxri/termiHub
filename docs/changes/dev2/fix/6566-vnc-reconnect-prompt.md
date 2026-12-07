### Fixed

- A VNC or RDP password typed into the connect prompt with **Save password** ticked is now
  really saved once the connection succeeds, also when the connection was opened with
  **Save and connect** in the editor. The next connect from the sidebar uses it (#6566).
- Reconnecting a saved VNC connection whose server needs a password, with no password
  saved, now asks for the password instead of ending on "password check failed!". A
  rejected VNC password is shown as an authentication failure (#6566).
