### Changed

- Services: on a tunnel or file server that failed, the step that clears the error ("Use 15007",
  "Edit connection", "Edit", "Unlock", "Connect agent") is now the button, and Retry follows it as
  a quiet link. Before, Retry was the only button and usually failed again. Rows without such a
  step (a timeout, a target that refuses) keep Retry as the button. The row, Activity and Open
  connections show the same order (#7874).
