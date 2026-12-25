### Fixed

- Automations: every run now says it ended by one rule. A run that finishes in a
  terminal you are not looking at, or while termiHub's window is in the
  background, shows a short "Ran “Deploy” in Bash 2" toast with Show Bash 2;
  before, a run on one terminal said nothing while a run on several did. A run
  you watch still says nothing. A run that fails while the window is in the
  background asks the OS for attention, the way the terminal bell does (#8582).
