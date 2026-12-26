### Fixed

- Command palette: a connection that is already open is listed once, as its connection's row,
  instead of also as a tab row. Enter goes to its tab and `Alt+Enter` opens another session, also
  on the top hit. On a row without a second action `Alt+Enter` now does nothing instead of acting
  as Enter. A connection saved on a remote agent goes to its open tab too, with the same hint and
  `Alt+Enter` (#9224).
