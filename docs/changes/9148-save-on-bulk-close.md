### Fixed

- Closing several tabs at once no longer only discards unsaved editors (#9148). Closing a panel,
  a group or the other groups, Close others / Close tabs to the right / Close all, launching a
  workspace, closing a window and quitting now list what closes in one shared list, with **Save**
  on each unsaved editor and **Save all and close** (**Save all and quit**, **Save all and
  launch**). A save that fails or is cancelled keeps the dialog open and closes nothing.
- The Close window / Quit dialog keeps Cancel, the red close and **Move tabs** on one row, and
  its five-line lead is one sentence; the rows say the rest (#9151).
