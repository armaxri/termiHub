### Fixed

- Accessibility: a button or menu entry that is off and says why can now be
  reached with the keyboard, shows its reason on keyboard focus, and has a
  screen reader speak the reason. This covers the transfer view's copy arrows,
  find Previous/Next, the remote desktop's Files button, transfer Retry, the
  off actions of confirmation dialogs (their reasons now all sit in the
  dialog's footer), Automations ▸ Run and Run on…, the trigger kinds that
  can't start, the file actions while an agent reconnects, serial RTS under
  flow control and Text size ▸ Reset. Before, Tab or the arrow keys skipped
  them, so the reason was never shown or spoken (#9023).
