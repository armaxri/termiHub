### Changed

- Services: a running tunnel or file server whose saved changes are not live yet shows the amber
  warning triangle in place of the green running dot, and its tooltip starts with "Restart to
  apply your changes.". Its hover action and <kbd>Space</kbd> are Restart, the step that applies
  them; once restarted it is a plain running row again, where Space stops it (#8228).
