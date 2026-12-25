### Fixed

- Jump-host fields in the SSH connection editor now behave like the target's: an empty hop shows no
  errors until you leave a field or try to save, the hop's own Address, Username or Port is marked,
  the footer's "Still needed" line names each hop field with a link to it, and a refused Save moves
  focus to the first hop field that needs fixing (#8885).
