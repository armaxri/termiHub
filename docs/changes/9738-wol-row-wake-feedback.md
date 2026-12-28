### Fixed

- Wake-on-LAN: waking a saved device from its row now reports only through its notification. It
  clears an older notice from the form, no longer repeats a failure as a form error, and never
  marks the form's MAC or Broadcast field, whose values were not sent (#9738).
