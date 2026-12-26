### Fixed

- Services: a service that runs but fails, counted in "1 failing", now says why under its row at
  rest, like a failed one: the reason ("db:5432 refused the connection.") and the step that makes
  it work ("Edit what to reach"), in the warning tone (#9037). Retry is not offered, since it runs.
