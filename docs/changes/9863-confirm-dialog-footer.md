### Fixed

- Confirmation dialogs keep their footer tidy: why a button is off (such as "Paste as one line" on
  a long paste) now reads on its own line above the buttons instead of a narrow six-line column
  beside them, and when the buttons do not fit on one row they stack together as one column, so
  the confirm button ("Paste to 4 terminals") is never left alone on a second row. The long-paste
  reason is shorter too: "Too long to join into one line (over 5,000 characters)." (#9863).
