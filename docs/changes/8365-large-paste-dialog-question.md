### Changed

- Terminal: the large-paste confirmation asks like the other paste
  confirmations: "Paste 1,320 lines into router-1?" with the warning glyph,
  instead of "Large paste" and "Are you sure?" (#8365). The message says what
  makes the paste large.
- Paste confirmations keep the terminal's name on one line ("router-1" no
  longer splits at its hyphen). A long name is cut in its middle and shown in
  full on hover.
- Paste confirmations say why **Paste as one line** is off when a paste is too
  long to join, and leave it out for a paste that has no line breaks.
