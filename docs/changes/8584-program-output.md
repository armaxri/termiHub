### Changed

- Automations: the output of a _Run local process_ step now says whose it is
  ("Build the release · step 1"), leaves "Running" with the run (Failed and its
  exit code, no spinner or Stop), and keeps the automation list readable at the
  smallest window. The run's toast and its History entry offer **Show output**
  from any view, and the History keeps the last 20 lines the program printed
  (#8584).
