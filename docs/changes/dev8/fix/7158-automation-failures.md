### Changed

- A failed automation run says why in plain words and in the editor's units ("Waited 60 s
  for “deployed”, but it never appeared.") instead of the runner's internal error text. The
  toast shows the same next step as the History, and offers **Run again…** when a retry can
  help (a timeout, a lost terminal, a program that failed) and **Edit** when the automation
  itself is wrong ([#7158](https://github.com/armaxri/termiHub/issues/7158)).
