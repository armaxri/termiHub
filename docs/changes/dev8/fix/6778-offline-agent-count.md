### Fixed

- Services: the line of an offline agent counts every service under it that
  may still run there. A service whose agent had not answered before it went
  offline now reads like the others, with the same Connect agent step, instead
  of "Check again" (#6778).
