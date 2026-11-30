### Fixed

- Services: the red "Failed to start …" toast of a tunnel or file server now belongs to that
  service. Starting it again replaces the toast, and it goes away once the service runs, so after
  a successful Retry no failure message is left on screen. While the Services sidebar or the
  service's Activity already shows the error, no toast repeats it (#6248).
- Services: the tab of a saved tunnel or file server is titled by its name alone instead of
  "Edit: …", which was wrong while it showed the Activity view (#6248).
