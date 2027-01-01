### Fixed

- Notices: a program error such as "Cannot read properties of undefined" no longer shows as the
  reason of a failure notice. The notice says "termiHub ran into an unexpected problem." and
  keeps the technical error behind Details and in the log. This covers every failure notice,
  including "Couldn't load agent sessions".
