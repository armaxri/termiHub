### Fixed

- Quitting with several windows open asks once (#9150). The window you quit from comes to the
  front with one **Quit termiHub?** dialog that lists what every window would lose, grouped under
  each window's name, instead of a hidden dialog in every window and a silent wait after you
  answered one. **Save** on an editor of another window saves it there; **Cancel** keeps all
  windows open. Restarting for an update asks the same way.
