### Changed

- The remote desktop **Clipboard** popover no longer sends an empty text box,
  which used to clear the remote's clipboard and still report success. While
  the box is empty, **Send to remote** is off ("Type or paste text to send")
  and **Copy to this computer** is off ("The box is empty"), and each says why
  on hover and focus. A text, image or files send or copy is confirmed by a
  status line under its buttons, inside the popover, not in a corner toast.
  Failures still show a toast (#9887).
