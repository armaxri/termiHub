### Fixed

- Terminal: a terminal that cannot take input no longer looks live or drops keys without a word
  (#9117). While it reconnects, after its session ended or was lost, and while another window or
  computer controls it, its cursor is hidden. A key or paste it does not send makes the notice at
  the top of the pane pulse, and the screen reader says what was not sent. The reconnect note now
  reads "Input is paused: keys you press now are not sent." instead of "Typing waits…", which read
  as if keys were held for later. The terminal menu's **Paste** is off while input is paused and
  says why. "Session lost" says "Press Enter to start a new shell.", and Enter does that.
