### Fixed

- Connection editor: a failed Test result now reads in full at every window width, with what to
  check, on its own row above the buttons instead of being cut mid-word (#8296). A successful
  test still sits beside Test on one line.
- Connection editor: a blocked save now says "Not saved. Still needed: host, username" and names
  every missing field, each a link to the field, instead of repeating the first field's label
  and dropping the rest (#8298).
