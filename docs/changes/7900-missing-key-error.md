### Changed

- SSH: a key file that does not exist now gets its own screen, "SSH key file not found" (#7900).
  It names the path termiHub looked for (or, for a blank Key path, the default keys it tried),
  suggests no `ssh-keygen` command, and makes **Edit connection** the main, focused button. The
  editor's Test result says the same. The screen for a key termiHub cannot load names its path
  in the hint as well.
- A timed-out connect shows its hint without the red raw-error box; the raw text is under
  Details, as for the other failures (#7900).
